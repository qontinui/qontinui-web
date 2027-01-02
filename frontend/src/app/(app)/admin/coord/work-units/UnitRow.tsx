"use client";

/** One of coord's work units on one line, with its detail behind a click. */

import { Badge } from "@/components/ui/badge";
import {
  RecordRow,
  RowTime,
  StatusBadge,
  relativeTime,
} from "@/components/console";
import {
  PLAN_STATUS_PALETTE,
  PLAN_TIME_ABSENT,
  derivePlanStatus,
  planRowTime,
  type CoordPlanRow,
} from "@/components/admin/coord/planStatus";
import type { DifficultyCell } from "@/components/admin/coord/planDifficulty";
import type { SpawnTarget } from "../plans/PlanListDetail";
import { sessionLabel } from "../plans/planList";
import { besideAnswer } from "./blockReason";
import { UnitDetail } from "./UnitDetail";
import type { BlockState, QuestionState } from "./useWorkUnits";
import {
  blockedOn,
  handedOverPr,
  inWords,
  unitTitle,
  unitWork,
  type UnitGroup,
} from "./workUnits";

/** The second line of a blocked row: why, as far as it is known by now. */
function blockLine(
  row: CoordPlanRow,
  block: BlockState | undefined,
  question: QuestionState | null
): string {
  // What stands beside the question is not settled by it.
  const other = typeof block === "object" ? besideAnswer(block.why) : null;
  if (question?.state === "open") {
    return ["Waits for your answer to a question.", other]
      .filter(Boolean)
      .join(" ");
  }
  if (question?.state === "gone") {
    return other !== null
      ? `${other} The question with it is no longer open.`
      : "The question it waited for is no longer open.";
  }
  if (typeof block === "object") return block.why;
  const own = blockedOn(row);
  if (own !== null) return inWords(own).why;
  return block === "failed"
    ? "The reason could not be read."
    : "Reading the reason…";
}

/** "blocked 34d", or "blocked" while it is not known since when. */
function blockedTag(since: string | null): string {
  return since === null
    ? "blocked"
    : `blocked ${relativeTime(since).replace(/ ago$/, "")}`;
}

export function UnitRow({
  row,
  group,
  block,
  questionOf,
  difficulty,
  expanded,
  onToggle,
  onStart,
}: {
  row: CoordPlanRow;
  /** The group it is listed under, or null in the list of everything. */
  group: UnitGroup | null;
  block?: BlockState;
  /** What became of the question a block names; not in the list of all. */
  questionOf?: (id: string) => QuestionState;
  difficulty: DifficultyCell;
  expanded: boolean;
  onToggle: () => void;
  onStart: (target: SpawnTarget) => void;
}) {
  const pr = handedOverPr(row);
  const title = unitTitle(row);
  const work = unitWork(row);
  const session = sessionLabel(work);
  // "No session" is news for work that should have one, and only there.
  const note =
    session ??
    (group === "prs" || group === "noplan"
      ? work.kind === "no_session"
        ? "No session reported"
        : "Sessions not read"
      : null);
  const question =
    typeof block === "object" && block.question !== null
      ? (questionOf?.(block.question) ?? null)
      : null;
  const second =
    group === "blocked"
      ? blockLine(row, block, question)
      : pr !== null
        ? pr.why
        : null;

  const time =
    pr !== null
      ? { at: row.created_at ?? null, verb: "Handed over" }
      : group === "noplan"
        ? { at: row.updated_at ?? null, verb: "Changed" }
        : { ...planRowTime(row), absent: PLAN_TIME_ABSENT };
  const status = derivePlanStatus({ status: row.status });

  return (
    <RecordRow
      data-testid="coord-plan-card"
      rowKey={row.slug}
      expanded={expanded}
      onToggle={onToggle}
      // In a group every row has the same status: its heading says it.
      attention={group === null ? status.attention : undefined}
      identity={
        group === "blocked"
          ? blockedTag(typeof block === "object" ? block.since : null)
          : undefined
      }
      label={
        <>
          <span
            className="block truncate @max-[45rem]/record-row:line-clamp-2 @max-[45rem]/record-row:whitespace-normal"
            title={title}
          >
            {title}
          </span>
          {second !== null && (
            <span
              className="block truncate text-xs text-muted-foreground @max-[45rem]/record-row:line-clamp-2 @max-[45rem]/record-row:whitespace-normal"
              title={second}
              data-testid="coord-work-units-why"
            >
              {second}
            </span>
          )}
          {note !== null && (
            <span className="block truncate text-xs text-muted-foreground @min-[45rem]/record-row:hidden">
              {note}
            </span>
          )}
        </>
      }
      status={
        <>
          {note !== null && (
            <Badge
              variant="outline"
              className={`hidden max-w-[16rem] text-[11px] @min-[45rem]/record-row:inline-flex ${session ? "text-foreground" : "text-muted-foreground"}`}
              title={session ? `Session: ${session}` : note}
              data-testid="coord-work-units-session"
            >
              <span className="truncate">{note}</span>
            </Badge>
          )}
          {group === null &&
            (pr !== null && status.kind === "unknown" ? (
              <Badge variant="outline" className="text-[11px]">
                Handed over
              </Badge>
            ) : (
              <StatusBadge status={status} palette={PLAN_STATUS_PALETTE} />
            ))}
        </>
      }
      time={
        group === "blocked" ? undefined : (
          <RowTime {...time} prefix={`${time.verb.toLowerCase()} `} />
        )
      }
    >
      <UnitDetail
        row={row}
        title={title}
        pr={pr}
        work={work}
        questionOf={questionOf}
        difficulty={difficulty}
        onStart={onStart}
      />
    </RecordRow>
  );
}
