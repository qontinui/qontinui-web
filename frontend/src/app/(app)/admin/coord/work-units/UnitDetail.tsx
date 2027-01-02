"use client";

/**
 * What opening a work unit shows: why it is blocked or stuck, who works on
 * it, what it has delivered, and what to do next. One read per opened row.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink, FileText, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RecordDetail, relativeTime } from "@/components/console";
import { QuestionRecommendation } from "@/components/admin/coord/QuestionRecommendation";
import { PlanDifficultyBadge } from "@/components/admin/coord/PlanDifficultyBadge";
import type { DifficultyCell } from "@/components/admin/coord/planDifficulty";
import type { CoordPlanRow } from "@/components/admin/coord/planStatus";
import {
  fetchPlanDelivery,
  fetchPlans,
  type PlanDeliveryResponse,
} from "@/lib/api/operations/coordPlans";
import type { SpawnTarget } from "../plans/PlanListDetail";
import type { WorkReading } from "../plans/planList";
import {
  readBlock,
  sessionsQuery,
  shortRepo,
  unitDay,
  unitWork,
  type BlockReading,
  type HandedOverPr,
} from "./workUnits";
import { useNamedQuestions, type QuestionState } from "./useWorkUnits";

type Reading =
  | { state: "pending" }
  | { state: "failed" }
  | { state: "loaded"; detail: PlanDeliveryResponse };

/** Read when the row opens, and again when the unit has changed. */
function useUnitRecord({ slug, updated_at }: CoordPlanRow): Reading {
  const [reading, setReading] = useState<Reading>({ state: "pending" });
  useEffect(() => {
    let live = true;
    fetchPlanDelivery(slug).then(
      (detail) => live && setReading({ state: "loaded", detail }),
      () => live && setReading({ state: "failed" })
    );
    return () => {
      live = false;
    };
  }, [slug, updated_at]);
  return reading;
}

/**
 * Who works on it. The list of everything comes without sessions (they would
 * slow down twenty requests), so an opened row asks for its own.
 */
function useSessions(row: CoordPlanRow, served: WorkReading): WorkReading {
  const unread = served.kind === "unknown";
  const [found, setFound] = useState<WorkReading>({ kind: "pending" });
  useEffect(() => {
    if (!unread) return;
    let live = true;
    fetchPlans(sessionsQuery(row.slug)).then(
      ({ work_units }) => {
        const unit = work_units?.find((u) => u.slug === row.slug);
        if (live) setFound(unit ? unitWork(unit) : { kind: "unknown" });
      },
      () => live && setFound({ kind: "unknown" })
    );
    return () => {
      live = false;
    };
  }, [row.slug, unread]);
  return unread ? found : served;
}

function Sessions({ work }: { work: WorkReading }) {
  if (work.kind === "no_session") {
    return <p>No session reports working on it now.</p>;
  }
  if (work.kind === "pending") {
    return <p className="text-muted-foreground">Checking who works on it…</p>;
  }
  if (work.kind === "unknown") {
    return <p>Whether a session works on it could not be read.</p>;
  }
  if (work.kind !== "working") return null;
  return (
    <p data-testid="coord-work-units-sessions">
      Worked on by{" "}
      {work.sessions.map((s, i) => (
        <span key={`${s.id ?? s.name}:${i}`}>
          {i > 0 && ", "}
          {s.id ? (
            <Link
              href={`/sessions/${encodeURIComponent(s.id)}`}
              className="font-medium underline underline-offset-2"
            >
              {s.name}
            </Link>
          ) : (
            <span className="font-medium">{s.name}</span>
          )}
          {s.lastSeen && ` (active ${relativeTime(s.lastSeen)})`}
        </span>
      ))}
    </p>
  );
}

function Delivered({ detail }: { detail: PlanDeliveryResponse }) {
  const { citations, citations_error, delivery, delivery_error } = detail;
  const declared = delivery?.phases_declared_indices ?? [];
  const delivered = new Set(delivery?.phases_delivered ?? []);
  return (
    <>
      {declared.length > 0 && (
        <p>
          {declared.filter((i) => delivered.has(i)).length} of {declared.length}{" "}
          phase{declared.length === 1 ? "" : "s"} delivered.
        </p>
      )}
      {delivery_error !== undefined && (
        <p>What it has delivered could not be read.</p>
      )}
      {citations_error !== undefined && (
        <p>Its pull requests could not be read.</p>
      )}
      {citations !== undefined && citations.length > 0 && (
        <p data-testid="coord-work-units-prs">
          Pull requests:{" "}
          {citations.map((c, i) => (
            <span key={`${c.repo}#${c.pr_number}`}>
              {i > 0 && ", "}
              <a
                href={`https://github.com/${c.repo}/pull/${c.pr_number}`}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-2"
              >
                {shortRepo(c.repo)} #{c.pr_number}
              </a>
              {c.merged === true
                ? " (merged)"
                : c.closed_unmerged === true
                  ? " (closed, not merged)"
                  : ""}
            </span>
          ))}
        </p>
      )}
    </>
  );
}

function PullRequest({ pr, row }: { pr: HandedOverPr; row: CoordPlanRow }) {
  return (
    <>
      <p>
        This pull request could not merge, so coord asked an agent to split it
        or close it. The reason at that time: {pr.why}.
      </p>
      {row.status === "tier3_dispatched" && pr.checkedAt && (
        <p>
          Coord looked {relativeTime(pr.checkedAt)} and did not find it merged
          or closed.
        </p>
      )}
    </>
  );
}

/** Statuses in which a session is what comes next. */
const TO_START: readonly string[] = ["draft", "vetted", "ready", "in_progress"];

/** Why it is blocked, and what becomes of the question it waits for. */
function Blocked({
  block,
  question,
}: {
  block: BlockReading;
  question: QuestionState | null;
}) {
  return (
    <>
      <p data-testid="coord-work-units-block-reason">
        Blocked{block.since ? ` ${relativeTime(block.since)}` : ""}:{" "}
        <span className="[overflow-wrap:anywhere]">{block.why}</span>
        {block.ends !== null && ` ${block.ends}`}
      </p>
      {question?.state === "open" && (
        <QuestionRecommendation questionId={question.id} />
      )}
      {question?.state === "reading" && (
        <p className="text-muted-foreground">
          Checking whether that question is still open…
        </p>
      )}
      {question?.state === "gone" && (
        <p>
          That question is no longer open: it was answered or withdrawn. The
          note here is older.
        </p>
      )}
      {question?.state === "unknown" && (
        <p>Whether that question is still open could not be read.</p>
      )}
      {block.raw !== null && (
        <details className="text-xs text-muted-foreground">
          <summary className="w-fit cursor-pointer">Details</summary>
          <p className="[overflow-wrap:anywhere]">Coord wrote: {block.raw}</p>
        </details>
      )}
    </>
  );
}

export function UnitDetail({
  row,
  title,
  pr,
  work: served,
  questionOf,
  difficulty,
  onStart,
}: {
  row: CoordPlanRow;
  title: string;
  pr: HandedOverPr | null;
  work: WorkReading;
  /** What the list knows of the question; the list of all does not ask. */
  questionOf?: (id: string) => QuestionState;
  difficulty: DifficultyCell;
  onStart: (target: SpawnTarget) => void;
}) {
  const reading = useUnitRecord(row);
  const work = useSessions(row, served);
  const blocked = row.status === "blocked";
  const block =
    blocked && reading.state === "loaded"
      ? readBlock(row, reading.detail.recent_history ?? [])
      : null;
  const sessionId =
    work.kind === "working"
      ? (work.sessions.find((s) => s.id !== null)?.id ?? null)
      : null;
  const hasPlan = row.has_body === true;
  const named = block?.question ?? null;
  const ownQuestion = useNamedQuestions(
    named !== null && questionOf === undefined ? [named] : [],
    null
  );
  const question = named !== null ? (questionOf ?? ownQuestion)(named) : null;
  const answer = question?.state === "open" ? question.id : null;
  // One main button: the answer, the session at work, or the start of one.
  const startNext =
    pr === null &&
    work.kind === "no_session" &&
    TO_START.includes(row.status ?? "");
  const main = (is: boolean) => (is ? "default" : "outline");

  return (
    <RecordDetail
      data-testid="coord-work-units-detail"
      why={
        <div className="space-y-1 text-sm">
          <p className="font-medium @min-[45rem]/record-row:hidden">{title}</p>
          {block && <Blocked block={block} question={question} />}
          {pr && <PullRequest pr={pr} row={row} />}
          <Sessions work={work} />
          {reading.state === "loaded" && !pr && (
            <Delivered detail={reading.detail} />
          )}
          {reading.state === "pending" && (
            <p className="text-muted-foreground">Reading its record…</p>
          )}
          {reading.state === "failed" && (
            <p>
              The rest of its record could not be read. Close and open the row
              to try again.
            </p>
          )}
          {!pr && !hasPlan && (
            <p>
              {row.has_body === false
                ? "It has no plan document."
                : "Whether it has a plan document is not known."}
            </p>
          )}
          {!pr && <p>{unitDay(row)}</p>}
          {difficulty.kind === "rated" && (
            <p className="flex items-center gap-2">
              Difficulty <PlanDifficultyBadge cell={difficulty} />
            </p>
          )}
        </div>
      }
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {answer !== null && (
            <Button asChild size="sm">
              <Link
                href={`/admin/coord/questions/${encodeURIComponent(answer)}`}
                data-testid="coord-work-units-answer"
              >
                Answer
              </Link>
            </Button>
          )}
          {sessionId !== null && (
            <Button asChild size="sm" variant={main(answer === null)}>
              <Link href={`/sessions/${encodeURIComponent(sessionId)}`}>
                Open session
              </Link>
            </Button>
          )}
          {pr !== null && (
            <Button asChild size="sm" variant={main(sessionId === null)}>
              <a href={pr.url} target="_blank" rel="noreferrer">
                <ExternalLink className="size-3.5" aria-hidden />
                Open pull request
              </a>
            </Button>
          )}
          {hasPlan && (
            <Button asChild size="sm" variant="outline">
              <Link
                href={`/admin/coord/plans?q=${encodeURIComponent(row.slug)}`}
                data-testid="coord-work-units-read-plan"
              >
                <FileText className="size-3.5" aria-hidden />
                Read the plan
              </Link>
            </Button>
          )}
          {/* The form writes instructions for a unit of work. A handed-over
              pull request is coord's to give to an agent, not this form's. */}
          {pr === null && (
            <Button
              type="button"
              size="sm"
              variant={main(startNext)}
              onClick={() =>
                onStart({
                  planSlug: row.slug,
                  workUnit: {
                    title: row.title,
                    status: row.status,
                    has_body: row.has_body,
                    body_provenance: row.body_provenance,
                    body_unknown_reason: row.body_unknown_reason,
                  },
                })
              }
              title="Opens a form with the computer and the instructions. Nothing starts until you confirm it there."
              data-testid="coord-plan-card-spawn-btn"
            >
              <Play className="size-3.5" aria-hidden />
              {work.kind === "working"
                ? "Start another session…"
                : blocked
                  ? "Start a session anyway…"
                  : "Start a session…"}
            </Button>
          )}
          <Button asChild size="sm" variant="outline">
            <Link
              href={`/admin/coord/work-units/${encodeURIComponent(row.slug)}`}
              data-testid="coord-plan-card-link"
              title="Change its status, its schedule and its evidence"
            >
              Full page
            </Link>
          </Button>
        </div>
      }
      raw={row.slug}
    />
  );
}
