"use client";

/** The phases of a plan: which are confirmed, and what holds the others. */

import { useState, type ReactNode } from "react";
import {
  FilterTabs,
  RecordDetail,
  RecordList,
  RecordRow,
  RowTime,
  StatusBadge,
} from "@/components/console";
import type { PhaseLine, PhaseReading } from "./phaseState";
import { PLAN_PHASE_PALETTE, phaseStatus } from "./planProgressStatus";
import {
  NarrowReason,
  PullRequestLink,
  SectionHead,
  SessionLink,
  TextButton,
  useShown,
} from "./planPageParts";
import type { Start } from "./starts";
import type { PullRequestState } from "./types";
import { followsSentence } from "./waitWords";
import { dayWords } from "./words";

/** More phases than these are folded, and parted into confirmed and not. */
const MOST_AT_ONCE = 8;
const MOST_WHEN_WIDE = 16;
const FIRST = 6;

type Tab = "left" | "confirmed" | "all";

const iso = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString();

const SINCE: Partial<Record<PhaseLine["state"], string>> = {
  waiting: "set ",
  needs_you: "asked ",
  worked_on: "started ",
};

/** What the sentences of an opened line need beside the line. */
export interface PhaseContext {
  starts: readonly Start[];
  now: number;
}

const PULL_REQUEST_END: Record<PullRequestState, string> = {
  landed: "landed",
  open: "open",
  closed: "closed without landing",
};

function PhaseFacts({ line, known }: { line: PhaseLine; known: PhaseContext }) {
  const { pullRequests, sessions } = line;
  return (
    <div className="space-y-1.5">
      {line.explain.map((sentence) => (
        <p key={sentence}>{sentence}</p>
      ))}
      {line.waits.map((w) => (
        <p key={w.key}>
          {w.impossible ? "It waited for this" : "It waits for this"}: {w.line}
          {w.note && ` (${w.note})`}. {followsSentence(w, known.starts)}
        </p>
      ))}
      {pullRequests.length > 0 && (
        <p>
          Pull requests for it:{" "}
          {pullRequests.map((p, i) => (
            <span key={`${p.repo}#${p.number ?? i}`}>
              {i > 0 && ", "}
              <PullRequestLink repo={p.repo} number={p.number} /> (
              {[
                p.state ? PULL_REQUEST_END[p.state] : "not known",
                p.wholePlan && "for the whole plan",
              ]
                .filter(Boolean)
                .join(", ")}
              )
            </span>
          ))}
          .
        </p>
      )}
      {sessions.map((s) => (
        <p key={s.key}>
          {s.id !== null && s.name !== null ? (
            <SessionLink id={s.id} name={s.name} />
          ) : (
            "A session"
          )}{" "}
          worked on it
          {s.startedAt !== null &&
            ` from ${dayWords(s.startedAt, known.now)}`}: {s.end}.
        </p>
      ))}
    </div>
  );
}

function PhaseRow({
  line,
  marked,
  known,
  expanded,
  onToggle,
}: {
  line: PhaseLine;
  /** False when no phase of the plan has anything to show. */
  marked: boolean;
  known: PhaseContext;
  expanded: boolean;
  onToggle: () => void;
}) {
  // Whether it waits is said once, above the list, while that is not known.
  const status = marked && line.state !== "not_read" ? phaseStatus(line) : null;
  const reason =
    line.reason === null || status === null
      ? undefined
      : line.more > 0
        ? `${line.reason} +${line.more} more`
        : line.reason;
  return (
    <RecordRow
      identity={`Phase ${line.number}`.trim()}
      label={line.name || "No name is recorded for it"}
      labelWrapsWhenOpen
      status={
        status ? (
          <>
            <StatusBadge status={status} palette={PLAN_PHASE_PALETTE} />
            {reason && <NarrowReason>{reason}</NarrowReason>}
          </>
        ) : undefined
      }
      reason={reason}
      attention={status?.attention}
      time={
        line.since !== null ? (
          <RowTime
            at={iso(line.since)}
            verb="Since"
            prefix={SINCE[line.state]}
          />
        ) : undefined
      }
      expanded={expanded}
      onToggle={onToggle}
      data-testid="coord-plan-phase"
    >
      <RecordDetail why={<PhaseFacts line={line} known={known} />} />
    </RecordRow>
  );
}

/** The lines of one tab: another tab starts folded again. */
function PhaseList({
  lines,
  first,
  marked,
  known,
}: {
  lines: readonly PhaseLine[];
  first: number;
  marked: boolean;
  known: PhaseContext;
}) {
  const { shown, more } = useShown(lines, first, "phases");
  return (
    <>
      <RecordList
        items={shown}
        itemKey={(l) => l.key}
        renderRow={(line, { expanded, onToggle }) => (
          <PhaseRow
            line={line}
            marked={marked}
            known={known}
            expanded={expanded}
            onToggle={onToggle}
          />
        )}
      />
      {more}
    </>
  );
}

/** What of the phases is still on its way: all of it, or what holds them. */
type OnTheWay = "phases" | "holds" | null;

/** What stands in place of the list. */
function emptyWords(phases: PhaseReading, reading: OnTheWay): string {
  if (reading === "phases") return "Reading its phases…";
  if (phases.confirmed === null) return "Its phases could not be read.";
  return phases.confirmed.wholePlan
    ? "This plan names no phases. One landed pull request covers all of it."
    : "This plan has no phases, so this page cannot say how far it is.";
}

/** What the marks of the list cannot say, or null. */
function unmarkedWords(
  { lines, confirmed }: PhaseReading,
  reading: OnTheWay
): string | null {
  if (confirmed === null)
    return lines.some((l) => l.state !== "not_read")
      ? "Not all of its phases could be read, so how many are confirmed is not known."
      : "Whether they are confirmed could not be read.";
  if (lines.some((l) => l.state === "not_read"))
    return reading
      ? "Reading what the others wait for…"
      : "Only whether they are confirmed could be read, not what holds the others.";
  return lines.every((l) => l.state === "nothing_recorded")
    ? "No phase is confirmed yet."
    : null;
}

export function PlanPhases({
  phases,
  reading,
  known,
  wide,
  children,
  action,
}: {
  phases: PhaseReading;
  reading: OnTheWay;
  known: PhaseContext;
  wide: boolean;
  /** Stands beside the count: "Read the plan". */
  action: ReactNode;
  /** What that opens. */
  children?: ReactNode;
}) {
  const [chosen, setChosen] = useState<Tab | null>(null);
  const [explained, setExplained] = useState(false);
  const { lines, confirmed } = phases;
  const done = lines.filter((l) => l.state === "confirmed");
  const left = lines.filter((l) => l.state !== "confirmed");
  const long = lines.length > (wide ? MOST_WHEN_WIDE : MOST_AT_ONCE);
  const parted = long && done.length > 0 && left.length > 0;
  const tab: Tab = parted ? (chosen ?? "left") : "all";
  const marked = lines.some(
    (l) => l.state !== "nothing_recorded" && l.state !== "not_read"
  );
  const unmarked = unmarkedWords(phases, reading);

  return (
    <section
      className="space-y-2"
      aria-labelledby="plan-phases"
      data-testid="coord-plan-phases"
    >
      <SectionHead id="plan-phases" title="Phases">
        {lines.length > 0 && (
          <TextButton
            expanded={explained}
            onClick={() => setExplained(!explained)}
            data-testid="coord-plan-confirmed"
          >
            {confirmed === null ? "–" : confirmed.confirmed} of {lines.length}{" "}
            confirmed
          </TextButton>
        )}
        {action}
      </SectionHead>
      {explained && (
        <p className="text-sm text-muted-foreground">
          Confirmed: a landed pull request names the phase, or someone recorded
          proof. Not confirmed does not mean not done.
        </p>
      )}
      {children}
      {parted && (
        <FilterTabs<Tab>
          tabs={[
            { id: "left", label: "Not confirmed", count: left.length },
            { id: "confirmed", label: "Confirmed", count: done.length },
            { id: "all", label: "All", count: lines.length },
          ]}
          active={tab}
          onChange={setChosen}
          testIdPrefix="coord-plan-phases"
        />
      )}
      {lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {emptyWords(phases, reading)}
        </p>
      ) : (
        <>
          {unmarked && (
            <p className="text-sm text-muted-foreground">{unmarked}</p>
          )}
          <PhaseList
            key={tab}
            lines={{ left, confirmed: done, all: lines }[tab]}
            first={long ? (wide ? MOST_WHEN_WIDE : FIRST) : Infinity}
            marked={marked}
            known={known}
          />
        </>
      )}
    </section>
  );
}
