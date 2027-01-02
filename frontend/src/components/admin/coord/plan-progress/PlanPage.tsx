"use client";

/**
 * How far one plan got, what it waits for and whether it goes on by itself:
 * `/admin/coord/subprojects/<the plan's name>`.
 *
 * The sentences come from `readPlanProgress`; this file only places them. A
 * part that was not read says so in its own place and leaves the others.
 */

import { useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Play } from "lucide-react";
import { RefreshButton } from "@/components/console";
import { QuestionRecommendation } from "@/components/admin/coord/QuestionRecommendation";
import { SpawnModal } from "@/components/admin/coord/SpawnModal";
import { Button } from "@/components/ui/button";
import { PlanText } from "@/app/(app)/admin/coord/plans/PlanText";
import {
  usePlanDocument,
  type DocumentReading,
} from "@/app/(app)/admin/coord/plans/usePlanDocument";
import {
  CoordAdminOnly,
  ReadOnlyNotice,
} from "@/components/admin/coord/CoordAdminOnly";
import { askVerb, type AskReading } from "./asks";
import { valueOf } from "./types";
import { askHref, planSearchHref, unitHref } from "./links";
import { PlanChanges, PlanPullRequests, PlanSessions } from "./PlanClosedParts";
import { PlanPhases } from "./PlanPhases";
import { Clamped, LOW_LINK, SessionLink, TextButton } from "./planPageParts";
import { stateWords, type PlanAction, type PlanState } from "./planState";
import { PlanWaits } from "./PlanWaits";
import { lastSessionWords, type SessionReading } from "./sessions";
import { reposNamedBy, startText } from "./startForm";
import { summaryOf } from "./summaryLine";
import { ToneStrip } from "./ToneStrip";
import {
  missingBeside,
  usePlanProgress,
  type PlanReading,
} from "./usePlanProgress";
import { useWide } from "./useWide";
import { agoWords, askedWords, listWords, MINUTE, onDayWords } from "./words";

/** From this much content on, the phases and the rest stand side by side. */
const WIDE_FROM = 1600;
/** So long a started session may take before the button returns. */
const QUIET_START = 10 * MINUTE;
/** After this long without a fresh read nothing here is known to be good. */
const TOO_OLD = 10 * MINUTE;

function StateLine({
  reading,
  document,
}: {
  reading: PlanReading;
  document: DocumentReading;
}) {
  const { state } = reading.progress;
  const { readAt, late, now } = reading;
  const missing = [
    ...missingBeside(reading),
    ...(document.state === "failed" ? ["the plan's text"] : []),
  ];
  const age =
    readAt === null || state.kind === "reading"
      ? null
      : late
        ? `This may be out of date: the last refresh failed. Everything here was read ${onDayWords(readAt, now)} or later.`
        : `Read ${agoWords(readAt, now)}.`;
  const detail = [
    ...state.detail,
    missing.length > 0 && `Could not be read: ${listWords(missing)}.`,
    age,
    document.state === "loaded" &&
      document.late &&
      "The plan's text is from an earlier read: the last one failed.",
  ]
    .filter(Boolean)
    .join(" ");
  const old = late && readAt !== null && now - readAt > TOO_OLD;
  return (
    <ToneStrip
      // Green vouches for the plan, so everything must be read and fresh.
      tone={
        (old && state.tone !== "red") ||
        (state.tone === "green" && (late || missing.length > 0))
          ? "amber"
          : state.tone
      }
      headline={stateWords(state)}
      detail={detail}
      data-testid="coord-plan-state"
    />
  );
}

/** The one thing only the operator can do, and what coord recommends. */
function AskOfYou({ asks }: { asks: readonly AskReading[] }) {
  const [first, ...others] = asks;
  if (first === undefined) return null;
  const { question_id } = first.ask;
  return (
    <div className="space-y-2" data-testid="coord-plan-ask">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button asChild size="sm">
          <Link href={askHref(first.ask)}>{askVerb(first.open)}</Link>
        </Button>
        {others.map(({ ask, open }, i) => (
          <Link
            key={`${ask.question_id} ${ask.gate_id}`}
            href={askHref(ask)}
            className="min-h-6 text-sm underline underline-offset-2 [overflow-wrap:anywhere]"
          >
            {askVerb(open)}:{" "}
            {askedWords(ask.text, 60) ||
              `something that has no text (no. ${i + 2})`}
          </Link>
        ))}
      </div>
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
          title={
            disabled
              ? "The plan's text is still being read. The form needs it."
              : "Opens a form with the computer and the instructions. Nothing starts until you confirm it there."
          }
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
    <p
      className="text-sm [overflow-wrap:anywhere]"
      data-testid="coord-plan-last-session"
    >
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
  failed:
    "The plan's text could not be read. The button that reads this plan again tries once more.",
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

function UnknownPlan({
  slug,
  reading: { readAt, late, now },
}: {
  slug: string;
  reading: PlanReading;
}) {
  return (
    <div className="space-y-2 text-sm" data-testid="coord-plan-unknown">
      <p>
        There is no plan with this address in this project. It may have been
        renamed or removed, or the link is wrong.
      </p>
      {readAt !== null && (
        <p className="text-xs text-muted-foreground">
          Read {agoWords(readAt, now)}.
          {late && " The last try to read it again failed."}
        </p>
      )}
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
  const { refresh: readDocumentAgain, ...document } = usePlanDocument({
    artifactId: null,
    slug,
  });
  const { wide, ref } = useWide(WIDE_FROM);
  const [readsText, setReadsText] = useState(false);
  const [starting, setStarting] = useState(false);
  const startPlace = useRef<HTMLDivElement>(null);
  const closeForm = () => {
    setStarting(false);
    // The form gives the focus to nobody. Back to where it was opened.
    setTimeout(() => {
      const place = startPlace.current;
      (place?.querySelector("button") ?? place)?.focus();
    });
  };
  const [startedAt, setStartedAt] = useState<number | null>(null);

  const { progress, now, record, unknown } = reading;
  const { state } = progress;
  const asks = valueOf(progress.asks)?.items ?? [];
  const sessions = valueOf(progress.sessions);
  const summary =
    document.state === "loaded" ? summaryOf(document.detail.body) : null;
  // A start from here is news until some session has reported after it.
  const reported = Math.max(
    0,
    ...(
      sessions?.lines.map((l) => (l.lastWas === "started" ? 0 : l.lastAt)) ?? []
    ).map((at) => at ?? 0),
    ...reading.workingAt
  );
  const unheard = startedAt !== null && reported > startedAt ? null : startedAt;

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
        <div
          ref={startPlace}
          tabIndex={-1}
          className="order-4 col-span-2 outline-none empty:hidden @min-[45rem]/plan-page:order-none @min-[45rem]/plan-page:col-span-1"
        >
          {!unknown && (state.action !== null || unheard !== null) && (
            <CoordAdminOnly
              fallback={
                <ReadOnlyNotice label="Only an administrator can start a session" />
              }
            >
              <StartButton
                action={state.action}
                startedAt={unheard}
                now={now}
                // What the form says about the document must be settled first.
                disabled={document.state === "pending"}
                onStart={() => setStarting(true)}
              />
            </CoordAdminOnly>
          )}
        </div>
        <RefreshButton
          className="order-1 @min-[45rem]/plan-page:order-none"
          onRefresh={() =>
            Promise.all([reading.refresh(), readDocumentAgain()])
          }
          label="Read this plan again"
          title="The page also reads itself again every minute, without the plan's text."
          data-testid="coord-plan-refresh"
        />
        {!unknown && (
          <div className="order-3 col-span-full space-y-3 @min-[45rem]/plan-page:order-none">
            <StateLine reading={reading} document={document} />
            {state.kind === "needs_you" && <AskOfYou asks={asks} />}
          </div>
        )}
      </div>

      {unknown ? (
        <UnknownPlan slug={slug} reading={reading} />
      ) : (
        <>
          {(summary !== null || sessions !== null) && (
            <div className="max-w-5xl space-y-1.5">
              {summary !== null && (
                <Clamped
                  text={summary}
                  clamp="line-clamp-2 @max-[20rem]/plan-page:line-clamp-3"
                  className="text-sm text-muted-foreground [overflow-wrap:anywhere]"
                  data-testid="coord-plan-summary"
                />
              )}
              {sessions !== null && (
                <LastSession sessions={sessions} now={now} />
              )}
            </div>
          )}

          <div className="grid gap-x-8 gap-y-6 @min-[1600px]/plan-page:grid-cols-[min(60%,1100px)_minmax(0,1fr)]">
            <PlanPhases
              phases={progress.phases}
              reading={reading.recordOnTheWay}
              known={{ starts: valueOf(progress.waits)?.starts ?? [], now }}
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
                part={progress.waits}
                asks={progress.asks}
                planCannotGoOn={state.kind === "cannot_go_on"}
                wide={wide}
                now={now}
              />
              <PlanSessions part={progress.sessions} wide={wide} />
              <PlanPullRequests
                part={progress.pullRequests}
                commits={progress.commits}
                wide={wide}
              />
              <PlanChanges changes={progress.changes} now={now} wide={wide} />
            </div>
          </div>

          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <Link href={unitHref(slug)} className={LOW_LINK}>
              <CoordAdminOnly fallback="Its record and its proof">
                Change its status or add proof
              </CoordAdminOnly>
            </Link>
            <Link href={planSearchHref(slug)} className={LOW_LINK}>
              Find it in Plans
            </Link>
            <span className="break-all font-mono text-[11px] text-muted-foreground">
              {slug}
            </span>
          </p>
        </>
      )}

      {starting && (
        <SpawnModal
          open
          onClose={closeForm}
          planSlug={slug}
          workUnit={{
            // A search that found no text is not proof that there is none.
            has_body:
              document.state === "loaded"
                ? true
                : (record?.unit.has_body ?? "unknown"),
            body_provenance: record?.unit.body_provenance,
            body_unknown_reason: record?.unit.body_unknown_reason,
            title: progress.title,
            status: record?.unit.status,
          }}
          instructions={startText(
            {
              slug,
              status: record?.unit.status,
              now: reading.readAt ?? now,
            },
            progress
          )}
          namedRepos={reposNamedBy(record?.unit.metadata)}
          onSuccess={() => {
            setStartedAt(Date.now());
            void reading.refresh();
          }}
        />
      )}
    </div>
  );
}
