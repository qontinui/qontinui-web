"use client";

/**
 * How far one plan got, what it waits for and whether it goes on by itself:
 * `/admin/coord/subprojects/<the plan's name>`.
 *
 * The sentences come from `readPlanProgress`; this file only places them. A
 * part that was not read says so in its own place and leaves the others.
 */

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, Play } from "lucide-react";
import { HealthStrip, RefreshButton } from "@/components/console";
import { QuestionRecommendation } from "@/components/admin/coord/QuestionRecommendation";
import { SpawnModal } from "@/components/admin/coord/SpawnModal";
import { Button } from "@/components/ui/button";
import { PlanText } from "@/app/(app)/admin/coord/plans/PlanText";
import {
  usePlanDocument,
  type DocumentReading,
} from "@/app/(app)/admin/coord/plans/usePlanDocument";
import { askVerb, type AskReading } from "./asks";
import { askHref, planSearchHref, unitHref } from "./links";
import { PlanChanges, PlanPullRequests, PlanSessions } from "./PlanClosedParts";
import { PlanPhases } from "./PlanPhases";
import { Clamped, SessionLink, TextButton } from "./planPageParts";
import type { PlanAction, PlanState, Tone } from "./planState";
import { PlanWaits } from "./PlanWaits";
import { lastSessionWords, type SessionReading } from "./sessions";
import { summaryOf } from "./summaryLine";
import {
  usePlanProgress,
  type PlanReading,
  type SlotKey,
} from "./usePlanProgress";
import { useWide } from "./useWide";
import { agoWords, clockWords, MINUTE } from "./words";

/** From this much content on, the phases and the rest stand side by side. */
const WIDE_FROM = 1600;
/** So long a started session may take before the button returns. */
const QUIET_START = 10 * MINUTE;

const LEVEL = {
  red: "red",
  amber: "amber",
  grey: "neutral",
  green: "green",
} as const satisfies Record<Tone, string>;

const MARK: Record<Tone, string> = {
  red: "✕ ",
  amber: "",
  grey: "",
  green: "✓ ",
};

function StateLine({ reading }: { reading: PlanReading }) {
  const { state } = reading.progress;
  const { readAt, late, now } = reading;
  const age =
    readAt === null
      ? null
      : late
        ? `This may be out of date: the last refresh failed. Everything here was read at ${clockWords(readAt)} or later.`
        : `Read ${agoWords(readAt, now)}.`;
  const detail = [...state.detail, age].filter(Boolean).join(" ");
  return (
    <HealthStrip
      level={LEVEL[state.tone]}
      headline={
        <>
          {state.kind === "reading"
            ? state.sentence
            : `${MARK[state.tone]}${
                state.sentence.startsWith(state.badge) ? "" : `${state.badge}. `
              }${state.sentence}`}
          {detail && (
            <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
              {detail}
            </span>
          )}
        </>
      }
      data-testid="coord-plan-state"
    />
  );
}

/** The one thing only the operator can do, and what coord recommends. */
function AskOfHim({ asks }: { asks: readonly AskReading[] }) {
  const [first] = asks;
  if (first === undefined) return null;
  const { question_id } = first.ask;
  return (
    <div className="space-y-2" data-testid="coord-plan-ask">
      <Button asChild size="sm">
        <Link href={askHref(first.ask)}>{askVerb(first.open)}</Link>
      </Button>
      {question_id !== null && (
        <QuestionRecommendation questionId={question_id} />
      )}
    </div>
  );
}

const ACTION: Record<
  PlanAction,
  { words: string; variant: "default" | "outline" }
> = {
  go_on: { words: "Start a session…", variant: "default" },
  go_on_anyway: { words: "Start a session anyway…", variant: "outline" },
  check_and_close: { words: "Check and close…", variant: "default" },
};

function StartButton({
  action,
  startedAt,
  now,
  disabled,
  onStart,
}: {
  action: PlanState["action"];
  /** When a session was started from here. */
  startedAt: number | null;
  now: number;
  disabled: boolean;
  onStart: () => void;
}) {
  const since = startedAt === null ? null : Math.max(0, now - startedAt);
  return (
    <div className="flex flex-wrap items-center gap-3">
      {startedAt !== null && (
        <span
          className="text-xs text-muted-foreground"
          data-testid="coord-plan-started"
        >
          Started {agoWords(startedAt, Math.max(now, startedAt))}, no report yet
        </span>
      )}
      {action !== null && (since === null || since > QUIET_START) && (
        <Button
          type="button"
          size="sm"
          variant={ACTION[action].variant}
          disabled={disabled}
          onClick={onStart}
          title="Opens a form with the computer and the instructions. Nothing starts until you confirm it there."
          data-testid="coord-plan-start-session"
        >
          <Play className="size-3.5" aria-hidden />
          {ACTION[action].words}
        </Button>
      )}
    </div>
  );
}

/** Who worked on it last; the name opens that session. */
function LastSession({
  sessions,
  now,
}: {
  sessions: SessionReading;
  now: number;
}) {
  const words = lastSessionWords(sessions, now);
  if (words === null) return null;
  const [last] = sessions.lines;
  const name = last?.name ?? "";
  const linked = last && last.id !== null && name && words.startsWith(name);
  return (
    <p className="text-[13px]" data-testid="coord-plan-last-session">
      {linked && last.id !== null ? (
        <>
          <SessionLink id={last.id} name={name} />
          {words.slice(name.length)}
        </>
      ) : (
        words
      )}
    </p>
  );
}

const TEXT_NOTE: Record<Exclude<DocumentReading["state"], "loaded">, string> = {
  pending: "Reading the plan's text…",
  failed: "The plan's text could not be read. Reload the page to try again.",
  none: "The plan library holds no text for this plan.",
};

function TextOfPlan({
  document,
  title,
}: {
  document: DocumentReading;
  title: string;
}) {
  if (document.state !== "loaded")
    return (
      <p className="text-sm text-muted-foreground">
        {TEXT_NOTE[document.state]}
      </p>
    );
  return (
    <div
      className="max-h-[60vh] overflow-y-auto rounded-md border border-border bg-background/40 px-4 py-3"
      tabIndex={0}
      role="region"
      aria-label={`Text of ${title}`}
      data-testid="coord-plan-text"
    >
      <PlanText body={document.detail.body} title={document.detail.title} />
    </div>
  );
}

function UnknownPlan({ slug }: { slug: string }) {
  return (
    <div className="space-y-2 text-sm" data-testid="coord-plan-unknown">
      <p>
        There is no plan with this address in this project. It may have been
        renamed or removed, or the link is wrong.
      </p>
      <p>
        <Link
          href={planSearchHref(slug)}
          className="underline underline-offset-2"
        >
          Look for it in Plans
        </Link>
      </p>
    </div>
  );
}

export function PlanPage({ slug }: { slug: string }) {
  const reading = usePlanProgress(slug);
  const document = usePlanDocument({ artifactId: null, slug });
  const { wide, ref } = useWide(WIDE_FROM);
  const [readsText, setReadsText] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);

  const { progress, now, record, unknown } = reading;
  const { state, asks, waits, sessions } = progress;
  const summary =
    document.state === "loaded" ? summaryOf(document.detail.body) : null;
  const waitsForHim = state.kind === "needs_you" && asks !== null;
  const awaits = (...parts: SlotKey[]) =>
    parts.some((part) => reading.onTheWay.has(part));
  // Without coord's answer only the sessions that gates started are known.
  const lastSession =
    sessions !== null && (sessions.all || !awaits("answer")) ? sessions : null;

  return (
    <div
      ref={ref}
      className="@container/plan-page space-y-4 p-3 sm:p-6"
      data-testid="coord-plan-page"
      data-ui-bridge-id="coord-plan-page"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 @min-[45rem]/plan-page:grid-cols-[auto_minmax(0,1fr)_auto_auto]">
        <Button
          asChild
          variant="ghost"
          size="sm"
          className="justify-self-start text-muted-foreground"
        >
          <Link href="/admin/coord/subprojects" data-testid="coord-plan-back">
            <ArrowLeft className="size-3.5" aria-hidden />
            Subprojects
          </Link>
        </Button>
        <div className="order-2 col-span-2 @min-[45rem]/plan-page:order-none @min-[45rem]/plan-page:col-span-1 @min-[45rem]/plan-page:pt-1.5">
          <Clamped
            as="h2"
            text={progress.title}
            clamp="@max-[36rem]/plan-page:line-clamp-3"
            className="text-sm font-semibold [overflow-wrap:anywhere]"
            data-testid="coord-plan-title"
          />
        </div>
        <div className="order-4 col-span-2 empty:hidden @min-[45rem]/plan-page:order-none @min-[45rem]/plan-page:col-span-1">
          {!unknown && (state.action !== null || startedAt !== null) && (
            <StartButton
              action={state.action}
              startedAt={startedAt}
              now={now}
              // What the form says about the document must be settled first.
              disabled={document.state === "pending"}
              onStart={() => setStarting(true)}
            />
          )}
        </div>
        <RefreshButton
          className="order-1 @min-[45rem]/plan-page:order-none"
          onRefresh={reading.refresh}
          label="Read this plan again"
          title="The page also reads itself again every minute."
          data-testid="coord-plan-refresh"
        />
        {!unknown && (
          <div className="order-3 col-span-full space-y-3 @min-[45rem]/plan-page:order-none">
            <StateLine reading={reading} />
            {waitsForHim && <AskOfHim asks={asks} />}
          </div>
        )}
      </div>

      {unknown ? (
        <UnknownPlan slug={slug} />
      ) : (
        <>
          {(summary !== null || lastSession !== null) && (
            <div className="max-w-5xl space-y-1.5">
              {summary !== null && (
                <Clamped
                  text={summary}
                  clamp="line-clamp-2 @max-[20rem]/plan-page:line-clamp-3"
                  className="text-[13px] text-muted-foreground [overflow-wrap:anywhere]"
                  data-testid="coord-plan-summary"
                />
              )}
              {lastSession !== null && (
                <LastSession sessions={lastSession} now={now} />
              )}
            </div>
          )}

          <div className="grid gap-x-8 gap-y-6 @min-[1600px]/plan-page:grid-cols-[min(60%,1100px)_minmax(0,1fr)]">
            <PlanPhases
              phases={progress.phases}
              reading={
                awaits("record")
                  ? "phases"
                  : awaits("gates", "answer")
                    ? "holds"
                    : null
              }
              known={{
                pullRequests: progress.pullRequests,
                sessions: sessions?.lines ?? [],
                starts: waits?.starts ?? [],
                now,
              }}
              wide={wide}
              action={
                <TextButton
                  expanded={readsText}
                  onClick={() => setReadsText(!readsText)}
                  data-testid="coord-plan-read"
                >
                  {readsText ? "Close the plan's text" : "Read the plan"}
                </TextButton>
              }
            >
              {readsText && (
                <TextOfPlan document={document} title={progress.title} />
              )}
            </PlanPhases>
            <div className="min-w-0 space-y-4">
              <PlanWaits
                waits={waits}
                asks={asks}
                planCannotGoOn={state.kind === "cannot_go_on"}
                reading={awaits("gates")}
                wide={wide}
                now={now}
              />
              <PlanSessions
                sessions={sessions}
                reading={awaits("gates", "answer")}
                wide={wide}
              />
              <PlanPullRequests
                pullRequests={progress.pullRequests}
                reading={awaits("record", "answer")}
                wide={wide}
              />
              <PlanChanges
                changes={progress.changes}
                reading={awaits("record")}
                now={now}
                wide={wide}
              />
            </div>
          </div>

          <p className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <Link
              href={unitHref(slug)}
              className="underline underline-offset-2"
            >
              Change its status or add proof
            </Link>
            <Link
              href={planSearchHref(slug)}
              className="underline underline-offset-2"
            >
              Find it in Plans
            </Link>
            <span className="break-all font-mono text-[10px] text-muted-foreground/60">
              {slug}
            </span>
          </p>
        </>
      )}

      {starting && (
        <SpawnModal
          open
          onClose={() => setStarting(false)}
          planSlug={slug}
          workUnit={{
            // A search that found no text is not proof that there is none.
            has_body: document.state === "loaded" ? true : "unknown",
            title: progress.title,
            status: record?.unit.status,
          }}
          onSuccess={() => setStartedAt(Date.now())}
        />
      )}
    </div>
  );
}
