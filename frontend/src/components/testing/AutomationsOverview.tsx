"use client";

import { useRef } from "react";
import Link from "next/link";
import { format, formatDistanceStrict } from "date-fns";

import { LoadFailureWithRetry } from "@/components/overview/LoadFailureWithRetry";
import type { QueryRead } from "@/hooks/use-query-read";
import type { AutomationSummary } from "@/services/automation-overview";

import { comparisonPath, type TestingPaths } from "./paths";
import { RunMarks } from "./RunMarks";
import { Explanation, listedReason } from "./RunOutcome";
import { RunStatusBadge } from "./RunStatusBadge";
import {
  describePause,
  formatRunTime,
  formatSince,
  isLate,
  isUnused,
  plural,
  RUN_STATUS_WORDS,
  runVerdict,
  usualPause,
} from "./utils";

/** An automation and what the page says of it. */
interface JudgedAutomation {
  key: string;
  name: string;
  automation: AutomationSummary;
  /**
   * In the order of the list: its last run did not do its job; it has not run
   * for longer than usual; all is well; no run has ended yet; it has only runs
   * that do not count.
   */
  group: "needs_you" | "late" | "fine" | "unfinished" | "trial";
  /** It can need someone and be late as well. */
  isLate: boolean;
  isUnused: boolean;
}

const GROUPS: JudgedAutomation["group"][] = [
  "needs_you",
  "late",
  "fine",
  "unfinished",
  "trial",
];

const startsOf = ({ recent_runs }: AutomationSummary) =>
  recent_runs.map(({ started_at }) => Date.parse(started_at));

/** What tells, besides the last starts, how long an automation usually rests. */
const restsOf = ({ long_pauses, first_ended_run_at }: AutomationSummary) =>
  [
    long_pauses,
    first_ended_run_at === null ? undefined : Date.parse(first_ended_run_at),
  ] as const;

const didItsJob = (run: NonNullable<AutomationSummary["last_ended_run"]>) =>
  runVerdict({ ...run, failed_steps: run.steps.failed }).kind === "done";

function judge(
  automation: AutomationSummary,
  name: string,
  now: number
): JudgedAutomation {
  const { workflow_id, last_ended_run, active_run, last_run_at } = automation;
  const starts = startsOf(automation);
  // One that is running is neither late nor given up.
  const late =
    active_run === null && isLate(starts, now, ...restsOf(automation));
  return {
    key: workflow_id ? `id:${workflow_id}` : `name:${name}`,
    name,
    automation,
    group:
      last_ended_run === null
        ? active_run
          ? "unfinished"
          : "trial"
        : !didItsJob(last_ended_run)
          ? "needs_you"
          : late
            ? "late"
            : "fine",
    isLate: late,
    isUnused:
      active_run === null &&
      isUnused(Date.parse(last_run_at), starts, now, ...restsOf(automation)),
  };
}

/** What stands above the list. The first sentence is its heading. */
function summarize(used: JudgedAutomation[], unused: number): string[] {
  const count = (group: JudgedAutomation["group"]) =>
    used.filter((one) => one.group === group).length;
  const needing = count("needs_you");
  const late = used.filter((one) => one.isLate).length;
  const unfinished = count("unfinished");
  const ended = used.length - unfinished - count("trial");

  const sentences: string[] = [];
  /** "2 have", after a sentence that says of what. */
  const has = (n: number) =>
    [
      sentences.length === 0 ? plural(n, "automation") : n,
      n === 1 ? "has" : "have",
    ].join(" ");
  if (needing > 0) {
    sentences.push(
      used.length === 1
        ? "Your automation needs you."
        : ended === 1
          ? "1 of your automations needs you."
          : `${needing} of ${ended} automations ${needing === 1 ? "needs" : "need"} you.`
    );
  } else if (ended > 0 && late === 0) {
    sentences.push(
      ended === 1
        ? "The automation that has finished a run did its job the last time."
        : `All ${ended} automations that have finished a run did their job the last time.`
    );
  }
  if (late > 0) sentences.push(`${has(late)} not run for longer than usual.`);
  if (unfinished > 0)
    sentences.push(`${has(unfinished)} not finished a run yet.`);
  if (sentences.length > 0) return sentences;

  if (used.length > 0)
    return ["No automation has finished a run that counts yet."];
  return [
    unused > 0
      ? "No automation has run in the last 30 days."
      : "No automation has run in this project yet.",
  ];
}

interface AutomationsOverviewProps {
  projectId: string;
  read: QueryRead<AutomationSummary[]>;
  paths: TestingPaths;
}

/**
 * Which automations need someone, and why. The rules are those of `runVerdict`,
 * `isLate` and `isUnused` in `utils.tsx`.
 */
export function AutomationsOverview({
  projectId,
  read,
  paths,
}: AutomationsOverviewProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);

  return (
    <section className="space-y-3">
      <LoadFailureWithRetry
        what="your automations"
        read={read}
        focusAfterwards={headingRef}
      />
      {read.isLoading && (
        <p role="status" className="py-12 text-center text-muted-foreground">
          Loading…
        </p>
      )}
      {read.data && read.readAt !== null && (
        <Automations
          automations={read.data}
          // Everything is judged as of the moment that the page names.
          now={read.readAt}
          headingRef={headingRef}
          projectId={projectId}
          paths={paths}
        />
      )}
    </section>
  );
}

function Automations({
  automations,
  now,
  headingRef,
  projectId,
  paths,
}: {
  automations: AutomationSummary[];
  now: number;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  projectId: string;
  paths: TestingPaths;
}) {
  const judged = automations.flatMap((automation) => {
    const name = automation.workflow_name || automation.workflow_id;
    return name ? [judge(automation, name, now)] : [];
  });
  const unnamed = automations.find(
    ({ workflow_id, workflow_name }) => !workflow_id && !workflow_name
  );
  const used = GROUPS.flatMap((group) =>
    judged.filter((one) => one.group === group && !one.isUnused)
  );
  const unused = judged.filter((one) => one.isUnused);
  const [heading, ...others] = summarize(used, unused.length);
  const rows = (those: JudgedAutomation[]) =>
    those.map(({ key, ...one }) => (
      <AutomationRow
        key={key}
        {...one}
        now={now}
        projectId={projectId}
        paths={paths}
      />
    ));

  return (
    <>
      <div>
        <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold">
          {heading}
        </h2>
        {others.map((sentence) => (
          <p key={sentence}>{sentence}</p>
        ))}
        <p className="text-sm text-muted-foreground">
          Last read at {formatSince(now)}.
        </p>
      </div>

      {used.length > 0 && (
        <ul
          aria-label="Automations"
          className="divide-y divide-border rounded-lg border border-border"
        >
          {rows(used)}
        </ul>
      )}
      {unnamed && <UnnamedRuns runs={unnamed} href={paths.runs} />}
      {unused.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer py-1 text-muted-foreground">
            {unused.length === 1
              ? "1 automation has not run for more than 30 days"
              : `${unused.length} automations have not run for more than 30 days`}
          </summary>
          <ul
            aria-label="Automations that are not used any more"
            className="mt-2 divide-y divide-border rounded-lg border border-border"
          >
            {rows(unused)}
          </ul>
        </details>
      )}
      {judged.length > 0 && (
        <p className="text-sm text-muted-foreground">
          An automation that has never run is not here.
        </p>
      )}
    </>
  );
}

function UnnamedRuns({
  runs,
  href,
}: {
  runs: AutomationSummary;
  href: string;
}) {
  const { run_count, last_ended_run } = runs;
  const one = run_count === 1;
  const end =
    last_ended_run &&
    `; ${one ? "it" : "the last one"} ${didItsJob(last_ended_run) ? "did its job" : "did not do its job"}`;
  return (
    <p className="text-sm">
      <Link href={href} className="underline underline-offset-4">
        {one ? "1 run" : `${run_count} runs`}
      </Link>{" "}
      {one ? "names" : "name"} no automation{end}.
    </p>
  );
}

/** "Last ran Monday 22:10, usually every day." */
function describeSilence(
  automation: AutomationSummary,
  now: number
): string | null {
  const starts = startsOf(automation);
  const pause = usualPause(starts, ...restsOf(automation));
  const [last] = starts;
  if (pause === null || last === undefined) return null;
  const isThisWeek = now - last < 6 * 24 * 3_600_000;
  const when = isThisWeek
    ? format(last, "EEEE HH:mm")
    : formatRunTime(last, now);
  return `Last ran ${when}, usually ${describePause(pause)}.`;
}

function AutomationRow({
  name,
  automation,
  group,
  isLate: late,
  isUnused: unused,
  now,
  projectId,
  paths,
}: Omit<JudgedAutomation, "key"> & {
  now: number;
  projectId: string;
  paths: TestingPaths;
}) {
  const { last_ended_run: last, active_run, recent_runs } = automation;
  const before = recent_runs[1];
  const reason = last && group === "needs_you" ? listedReason(last) : null;
  const silence = late && !unused ? describeSilence(automation, now) : null;

  return (
    <li data-automation={name} className="space-y-1 px-4 py-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="min-w-48 flex-1 break-words font-medium [overflow-wrap:anywhere]">
          {name}
        </span>
        <div className="flex flex-wrap items-center gap-x-3 text-sm">
          {last && (
            <>
              <RunStatusBadge
                verdict={runVerdict({
                  ...last,
                  failed_steps: last.steps.failed,
                })}
              />
              <time
                dateTime={last.started_at}
                title={formatRunTime(last.started_at, now)}
              >
                {formatDistanceStrict(new Date(last.started_at), now, {
                  addSuffix: true,
                })}
                {late && !unused && ", longer than usual"}
              </time>
            </>
          )}
          {active_run && (
            <span>
              {RUN_STATUS_WORDS[active_run.status].toLowerCase()} since{" "}
              {formatSince(active_run.started_at, now)}
            </span>
          )}
          {group === "trial" && (
            <span className="text-muted-foreground">
              Only trial runs, recordings or simulated runs so far.
            </span>
          )}
        </div>
        {recent_runs.length > 0 && (
          <RunMarks runs={recent_runs} runHref={paths.run} />
        )}
      </div>
      {silence && <p className="text-sm">{silence}</p>}
      {last && group === "needs_you" && (
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 text-sm">
          <div className="min-w-64 flex-1">
            {reason && <Explanation key={reason.reason} inRow {...reason} />}
          </div>
          <div className="flex gap-4">
            <Link
              href={paths.run(last.id)}
              aria-label={`Open this run of ${name}`}
              className="underline underline-offset-4"
            >
              Open this run
            </Link>
            {before && (
              <Link
                href={comparisonPath({
                  project: projectId,
                  automation: automation.workflow_id || name,
                  run1: before.id,
                  run2: last.id,
                })}
                aria-label={`Compare with the run before of ${name}`}
                className="underline underline-offset-4"
              >
                Compare with the run before
              </Link>
            )}
          </div>
        </div>
      )}
    </li>
  );
}
