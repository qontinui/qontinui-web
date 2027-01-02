"use client";

/**
 * What a session group holds besides its plans: each a line that states its
 * main number and opens to the rest. Without a plan its note and its gates
 * stand open.
 */

import type { ReactNode } from "react";
import Link from "next/link";
import { RecordDetail, RecordList, RecordRow } from "@/components/console";
import { Badge } from "@/components/ui/badge";
import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import {
  ChangeLines,
  ClosedPart,
  SessionLines,
} from "@/components/admin/coord/plan-progress/PlanClosedParts";
import { gateHref } from "@/components/admin/coord/plan-progress/links";
import {
  Clamped,
  NarrowReason,
  PullRequestLink,
  RawNames,
  RawTexts,
  SessionLink,
  TextButton,
  useShown,
} from "@/components/admin/coord/plan-progress/planPageParts";
import type { SessionLine } from "@/components/admin/coord/plan-progress/sessions";
import {
  agoWords,
  counted,
  withoutMarks,
} from "@/components/admin/coord/plan-progress/words";
import { groupChanges } from "@/components/admin/coord/subprojects/groupChanges";
import {
  calledWords,
  cameFrom,
  gatesWords,
  groupGates,
  groupNote,
  groupPullRequests,
  groupSessions,
  pullRequestsWords,
  sessionLabel,
  sessionsWords,
  type GroupGate,
  type GroupPullRequest,
  type NamedSession,
} from "@/components/admin/coord/subprojects/groupMembers";
import { linksOf } from "@/components/admin/coord/subprojects/groupReasons";
import { nextStepWords } from "@/components/admin/coord/subprojects/subprojectStatus";
import type { MemberPreset } from "@/components/admin/coord/subprojects/SubprojectDialogs";
import type { SubprojectDetailResponse } from "@/lib/api/operations/coordSubprojects";

const FIRST = 8;
const FIRST_WHEN_WIDE = 12;
const LINK = "font-medium underline underline-offset-2";

interface PartProps {
  detail: SubprojectDetailResponse;
  wide: boolean;
}

const Quiet = ({ children }: { children: ReactNode }) => (
  <p className="text-xs text-muted-foreground">{children}</p>
);

const TheSession = ({ session }: { session: NamedSession }) => (
  <SessionLink id={session.id} name={calledWords(session)} />
);

/** What made a session come here, and what a next step is about. */
function LinkTo({ href, words }: { href: string; words: string }) {
  return href.startsWith("/") ? (
    <Link href={href} className={LINK}>
      {words}
    </Link>
  ) : (
    <a href={href} target="_blank" rel="noreferrer" className={LINK}>
      {words}
    </a>
  );
}

export function GroupSessions({
  detail,
  wide,
  now,
  onMove,
}: PartProps & { now: number; onMove: (preset: MemberPreset) => void }) {
  const sessions = groupSessions(detail, now);
  const actionOf = (session: SessionLine) => {
    const { id, name } = session;
    if (id === null) return undefined;
    const member = detail.sessions?.find((s) => s.agent_session_id === id);
    const from = member && cameFrom(member);
    return (
      <>
        {from && <LinkTo {...from} />}
        <CoordAdminOnly>
          <TextButton
            onClick={() =>
              onMove({
                kind: "session",
                id,
                label: name === null ? sessionLabel(session, now) : `“${name}”`,
              })
            }
            data-testid="coord-subproject-session-move"
          >
            Move or remove…
          </TextButton>
        </CoordAdminOnly>
      </>
    );
  };
  return (
    <ClosedPart
      title="Sessions"
      line={sessionsWords(detail, sessions)}
      wide={wide}
      testId="coord-subproject-sessions"
    >
      {sessions !== null && (
        <SessionLines
          sessions={sessions}
          wide={wide}
          empty="No session is listed."
          actionOf={actionOf}
          testId="coord-subproject-session-row"
        />
      )}
    </ClosedPart>
  );
}

function PullRequestItem({ pr }: { pr: GroupPullRequest }) {
  return (
    <li
      className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm"
      data-testid="coord-subproject-pr-row"
    >
      <PullRequestLink repo={pr.repo} number={pr.number} />
      <span className="text-xs text-muted-foreground">{pr.state}</span>
      {pr.author !== null && (
        <span className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          by <TheSession session={pr.author} />
        </span>
      )}
    </li>
  );
}

export function GroupPullRequests({ detail, wide }: PartProps) {
  const prs = groupPullRequests(detail);
  const { shown, more } = useShown(
    prs ?? [],
    wide ? FIRST_WHEN_WIDE : FIRST,
    "pull requests"
  );
  return (
    <ClosedPart
      title="Pull requests"
      line={pullRequestsWords(detail, prs)}
      wide={wide}
      testId="coord-subproject-prs"
    >
      {prs?.some((p) => p.state === "closed") && (
        <Quiet>“Closed” does not say whether the change landed.</Quiet>
      )}
      <ul className="space-y-2">
        {shown.map((pr) => (
          <PullRequestItem key={`${pr.repo}#${pr.number}`} pr={pr} />
        ))}
      </ul>
      {more}
    </ClosedPart>
  );
}

function GateRow({
  gate,
  expanded,
  onToggle,
}: {
  gate: GroupGate;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <RecordRow
      label={gate.name}
      labelWrapsWhenOpen
      status={
        <>
          <Badge
            variant="outline"
            className="shrink-0 text-[11px] font-normal text-muted-foreground"
          >
            {gate.tag}
          </Badge>
          <NarrowReason>{gate.reason}</NarrowReason>
        </>
      }
      reason={gate.reason}
      expanded={expanded}
      onToggle={onToggle}
      data-testid="coord-subproject-gate-row"
    >
      <RecordDetail
        why={
          <div className="space-y-1.5">
            {gate.says.map((sentence) => (
              <p key={sentence}>{sentence}</p>
            ))}
            {gate.setBy !== null && (
              <p className="[overflow-wrap:anywhere]">
                Set by <TheSession session={gate.setBy} />.
              </p>
            )}
            <RawTexts texts={gate.note === null ? [] : [gate.note]} />
          </div>
        }
        actions={
          <Link href={gateHref(gate.id)} className={`text-xs ${LINK}`}>
            Open the gate
          </Link>
        }
        raw={<RawNames>{gate.raw}</RawNames>}
      />
    </RecordRow>
  );
}

export function GroupGates({
  detail,
  wide,
  open,
}: PartProps & { open?: boolean }) {
  const gates = groupGates(detail);
  const { shown, more } = useShown(
    gates ?? [],
    wide ? FIRST_WHEN_WIDE : FIRST,
    "gates"
  );
  return (
    <ClosedPart
      title="Gates"
      line={gatesWords(detail, gates)}
      wide={wide}
      open={open}
      testId="coord-subproject-gates"
    >
      <Quiet>
        A gate holds work until something has happened, and can start a session
        then.
      </Quiet>
      {shown.length > 0 && (
        <RecordList
          items={shown}
          itemKey={(gate) => gate.id}
          renderRow={(gate, { expanded, onToggle }) => (
            <GateRow gate={gate} expanded={expanded} onToggle={onToggle} />
          )}
        />
      )}
      {more}
    </ClosedPart>
  );
}

/** What coord would tell a new session, each step with what it is about. */
export function GroupNextSteps({ detail, wide }: PartProps) {
  const steps = Array.isArray(detail.next_steps) ? detail.next_steps : null;
  const { shown, more } = useShown(
    steps ?? [],
    wide ? FIRST_WHEN_WIDE : FIRST,
    "next steps"
  );
  return (
    <ClosedPart
      title="Next steps"
      line={
        steps === null
          ? "They could not be read."
          : steps.length === 0
            ? "Coord has none."
            : `${counted(steps.length, "step")} that a new session would be told.`
      }
      wide={wide}
      testId="coord-subproject-next"
    >
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        {shown.map((step, i) => {
          const { source, remedy } = nextStepWords(step);
          const links = linksOf(step.refs, detail);
          return (
            <li key={`${step.source} ${i}`} data-testid="coord-subproject-step">
              <Quiet>{remedy === null ? source : `${source}: ${remedy}`}</Quiet>
              <Clamped
                text={withoutMarks(step.text)}
                clamp="line-clamp-4"
                className="[overflow-wrap:anywhere]"
              />
              {links.length > 0 && (
                <p className="flex flex-wrap gap-x-3 text-xs [overflow-wrap:anywhere]">
                  {links.map((link) => (
                    <LinkTo
                      key={link.href}
                      href={link.href}
                      words={link.words}
                    />
                  ))}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      {more}
    </ClosedPart>
  );
}

/** What one of its sessions left for the next one. */
export function GroupNotePart({
  detail,
  wide,
  open,
  now,
}: PartProps & { open?: boolean; now: number }) {
  const note = groupNote(detail);
  if (note === null) return null;
  return (
    <ClosedPart
      title="Note for the next session"
      line={
        note.at === null
          ? "When it was written is not known."
          : `Written ${agoWords(note.at, now)}.`
      }
      wide={wide}
      open={open}
      testId="coord-subproject-note"
    >
      <Clamped
        text={note.text}
        clamp="line-clamp-[12]"
        className="max-w-[46rem] whitespace-pre-wrap text-sm [overflow-wrap:anywhere]"
      />
      {note.by !== null && (
        <Quiet>
          Written by <TheSession session={note.by} />.
        </Quiet>
      )}
    </ClosedPart>
  );
}

export function GroupHistory({
  detail,
  wide,
  now,
}: PartProps & { now: number }) {
  const changes = groupChanges(detail);
  const last = changes?.[0];
  return (
    <ClosedPart
      title="What happened"
      line={
        changes === null
          ? "Not known: it could not be read."
          : last === undefined
            ? "Nothing is recorded."
            : `Last ${agoWords(last.at, now)}: ${last.what}`
      }
      wide={wide}
      testId="coord-subproject-history"
    >
      {changes !== null && (
        <ChangeLines
          changes={changes}
          wide={wide}
          testId="coord-subproject-history-row"
        />
      )}
    </ClosedPart>
  );
}
