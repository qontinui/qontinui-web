"use client";

/** What a plan waits for, and what starts when it has happened. */

import type { ReactNode } from "react";
import Link from "next/link";
import {
  RecordDetail,
  RecordList,
  RecordRow,
  RowTime,
  StatusBadge,
  untilLabel,
} from "@/components/console";
import { Button } from "@/components/ui/button";
import { askVerb, waitOfAsk, type AskReading } from "./asks";
import { WAIT_LABEL } from "./conditionWords";
import { askHref, gateHref, planHref } from "./links";
import {
  NarrowReason,
  PullRequestLink,
  RawNames,
  SectionHead,
  useShown,
} from "./planPageParts";
import { PLAN_WAIT_PALETTE, waitStatus } from "./planProgressStatus";
import type { Start, WaitReading } from "./starts";
import type { Wait } from "./waits";
import {
  followsSentence,
  followsWords,
  sinceVerb,
  timesOfWait,
} from "./waitWords";
import { clockWords, dayWords } from "./words";

const FIRST = 5;
const FIRST_WHEN_WIDE = 12;

function WaitTime({ wait, now }: { wait: Wait; now: number }) {
  if (wait.dueAt !== null && wait.dueAt > now)
    return (
      <span
        className="shrink-0 text-xs tabular-nums text-muted-foreground"
        title={`${dayWords(wait.dueAt, now)}, ${clockWords(wait.dueAt)}`}
      >
        {untilLabel(new Date(wait.dueAt).toISOString(), now)}
      </span>
    );
  if (wait.since === null) return null;
  return (
    <RowTime
      at={new Date(wait.since).toISOString()}
      verb="Since"
      prefix={`${sinceVerb(wait)} `}
    />
  );
}

/** What coord calls it, in the order somebody looks for it. */
const rawOf = (wait: Wait): string =>
  wait.gates
    .map((g) =>
      [g.predicate.kind, g.phase_name, g.gate_id, g.verdict_reason]
        .filter(Boolean)
        .join(" · ")
    )
    .join(" | ");

function WaitLinks({ wait, ask }: { wait: Wait; ask: AskReading | null }) {
  const [gate] = wait.gates;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
      {ask !== null && (
        <Button asChild size="sm">
          <Link href={askHref(ask.ask)}>{askVerb(ask.open)}</Link>
        </Button>
      )}
      {wait.pullRequests.map((p) => (
        <PullRequestLink
          key={`${p.repo}#${p.number}`}
          repo={p.repo}
          number={p.number}
        />
      ))}
      {wait.plan !== null && (
        <Link
          href={planHref(wait.plan)}
          className="underline underline-offset-2"
        >
          How far that plan got
        </Link>
      )}
      {gate && ask === null && (
        <Link
          href={gateHref(gate.gate_id)}
          className="underline underline-offset-2"
        >
          Open it in Gates
        </Link>
      )}
    </div>
  );
}

function WaitRow({
  wait,
  starts,
  ask,
  planCannotGoOn,
  now,
  expanded,
  onToggle,
}: {
  wait: Wait;
  starts: readonly Start[];
  /** What it asks the operator, when it is his to end. */
  ask: AskReading | null;
  planCannotGoOn: boolean;
  now: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const status = waitStatus(wait, { asksHim: ask !== null, planCannotGoOn });
  const follows = followsWords(wait, starts);
  const sentences = [
    ...wait.explain,
    ...(wait.impossible === null
      ? []
      : [`It cannot happen any more: ${wait.impossible}.`]),
    ...(wait.notChecked === null ? [] : [wait.notChecked]),
    followsSentence(wait, starts),
    timesOfWait(wait, now).join(" "),
  ].filter(Boolean);
  return (
    <RecordRow
      identity={WAIT_LABEL[wait.kind]}
      label={wait.note ? `${wait.line} (${wait.note})` : wait.line}
      labelWrapsWhenOpen
      status={
        <>
          {status && (
            <StatusBadge status={status} palette={PLAN_WAIT_PALETTE} />
          )}
          <NarrowReason>{follows}</NarrowReason>
        </>
      }
      reason={follows}
      attention={status?.attention}
      time={<WaitTime wait={wait} now={now} />}
      expanded={expanded}
      onToggle={onToggle}
      data-testid="coord-plan-wait"
    >
      <RecordDetail
        why={
          <div className="space-y-1.5">
            {sentences.map((s) => (
              <p key={s} className="[overflow-wrap:anywhere]">
                {s}
              </p>
            ))}
          </div>
        }
        actions={<WaitLinks wait={wait} ask={ask} />}
        raw={<RawNames>{rawOf(wait)}</RawNames>}
      />
    </RecordRow>
  );
}

export function PlanWaits({
  waits,
  asks,
  planCannotGoOn,
  reading,
  wide,
  now,
}: {
  /** Null when they were not read. */
  waits: WaitReading | null;
  asks: readonly AskReading[] | null;
  planCannotGoOn: boolean;
  /** They are still on their way. */
  reading: boolean;
  wide: boolean;
  now: number;
}) {
  const { shown, more } = useShown(
    waits?.waits ?? [],
    wide ? FIRST_WHEN_WIDE : FIRST,
    "waits"
  );
  const askOf = (wait: Wait) =>
    asks?.find((a) => waitOfAsk(a.ask, waits) === wait) ?? null;
  const note = (text: ReactNode) => (
    <p className="text-sm text-muted-foreground">{text}</p>
  );
  const count = waits?.waits.length;
  return (
    <section
      className="space-y-2"
      aria-labelledby="plan-waits"
      data-testid="coord-plan-waits"
    >
      <SectionHead
        id="plan-waits"
        title={count === 0 ? "Waits for nothing" : `Waits for ${count ?? "–"}`}
      />
      {waits === null ? (
        note(
          reading
            ? "Reading what it waits for…"
            : "What it waits for could not be read."
        )
      ) : (
        <>
          <RecordList
            items={shown}
            itemKey={(w) => w.key}
            renderRow={(wait, { expanded, onToggle }) => (
              <WaitRow
                wait={wait}
                starts={waits.starts}
                ask={askOf(wait)}
                planCannotGoOn={planCannotGoOn}
                now={now}
                expanded={expanded}
                onToggle={onToggle}
              />
            )}
          />
          {more}
          {waits.afterwards.map((line) => (
            <p key={line} className="text-xs text-muted-foreground">
              {line}
            </p>
          ))}
          {!waits.complete &&
            note("More is set for this plan than could be read at once.")}
        </>
      )}
    </section>
  );
}
