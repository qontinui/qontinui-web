"use client";

/**
 * The runner-database row on a Dev Ops machine card: ONE state, worst first,
 * then how old the report is (plans
 * `2026-11-27-devops-runner-database-degraded-is-invisible-to-coord` Phase 6
 * and `2026-12-29-devops-a-saturated-runner-database-pool-reads-ok-to-coord`
 * Phase 4). Presentation only: which state, and every word about the pool, is
 * decided in `runnerReportStatus.ts` and `runnerDatabasePool.ts`.
 *
 * A full pool reads in a fixed order — state, effect, response, since when,
 * report age — one element per line on a narrow card and side by side on a
 * wide one. The width asked about is the CARD's (`@container`), not the
 * screen's: three cards share a wide screen.
 */

import { rowAccentProps, StatusBadge } from "@/components/console";
import { relativeTime } from "@/components/console/time";
import {
  POOL_EFFECT,
  poolEndedText,
  poolNotMeasuredText,
  poolResponseText,
  poolTimingText,
} from "./runnerDatabasePool";
import {
  DATABASE_PALETTE,
  operatorUnknownReason,
  type DatabaseView,
} from "./runnerReportStatus";

type ViewOf<S extends DatabaseView["state"]> = Extract<
  DatabaseView,
  { state: S }
>;

const CANNOT_TELL_POOL = "cannot tell whether the pool is full";

function reportAgeText(
  reportedAt: string | null,
  nowMs: number | undefined
): string {
  return reportedAt
    ? `reported ${relativeTime(reportedAt, { now: nowMs })}`
    : "report time unknown";
}

function PoolFull({
  view,
  nowMs,
}: {
  view: ViewOf<"pool_saturated">;
  nowMs?: number;
}) {
  return (
    <div
      {...rowAccentProps(
        view.status,
        "@container rounded-md border border-border bg-card/30 px-2 py-1 text-xs"
      )}
      data-testid="devops-runner-database-pool-full"
      data-status-kind={view.status.kind}
    >
      <div className="grid grid-cols-1 gap-x-3 gap-y-1 @lg:grid-cols-[auto_1fr_1fr]">
        <div>
          <StatusBadge status={view.status} palette={DATABASE_PALETTE} />
        </div>
        <p data-testid="devops-runner-database-effect">{POOL_EFFECT}</p>
        <p data-testid="devops-runner-database-response">
          {poolResponseText(view.episode.forMs)}
        </p>
        <p
          className="@lg:col-start-2"
          data-testid="devops-runner-database-since"
        >
          {poolTimingText(view.episode)}
        </p>
        <p
          className="text-muted-foreground"
          data-testid="devops-runner-database-age"
        >
          {reportAgeText(view.reportedAt, nowMs)}
        </p>
      </div>
    </div>
  );
}

function Degraded({
  view,
  nowMs,
}: {
  view: ViewOf<"degraded">;
  nowMs?: number;
}) {
  return (
    <div
      {...rowAccentProps(
        view.status,
        "rounded-md border border-border bg-card/30 px-2 py-1 text-xs"
      )}
      data-testid="devops-runner-database-degraded"
      data-status-kind={view.status.kind}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <StatusBadge status={view.status} palette={DATABASE_PALETTE} />
        <span data-testid="devops-runner-database-cause">{view.cause}</span>
        <span
          className="text-muted-foreground"
          data-testid="devops-runner-database-since"
        >
          {view.since
            ? `since ${relativeTime(view.since, { now: nowMs })}`
            : "since unknown — the report named no onset"}
        </span>
      </div>
      {view.lastError && (
        <p
          className="mt-0.5 truncate text-[11px] text-muted-foreground"
          title={view.lastError}
          data-testid="devops-runner-database-last-error"
        >
          last error: {view.lastError}
        </p>
      )}
    </div>
  );
}

/** The pool's own line under the state, when it has something to add. */
function PoolNote({ note }: { note: NonNullable<DatabaseView["note"]> }) {
  const common = {
    "data-testid": "devops-runner-database-pool-note",
    "data-pool-note": note.kind,
  };
  if (note.kind === "unknown") {
    return (
      <p className="text-xs text-amber-200" title={note.detail} {...common}>
        {CANNOT_TELL_POOL} — {operatorUnknownReason(note.reason)}
      </p>
    );
  }
  return (
    <p className="text-[11px] text-muted-foreground" {...common}>
      {note.kind === "not_measured"
        ? poolNotMeasuredText(note.failedCalls)
        : "coord does not report whether the pool is full yet"}
    </p>
  );
}

/**
 * The database row. Every arm renders something — an unknown verdict reads
 * "unknown — <reason>", never nothing and never "ok".
 */
export function RunnerDatabaseRow({
  view,
  nowMs,
}: {
  view: DatabaseView;
  nowMs?: number;
}) {
  return (
    <div
      data-testid="devops-runner-database"
      data-runner-database-verdict={view.state}
    >
      <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1">
        Database
      </h4>
      {view.state === "pool_saturated" ? (
        <PoolFull view={view} nowMs={nowMs} />
      ) : view.state === "degraded" ? (
        <Degraded view={view} nowMs={nowMs} />
      ) : view.state === "ok" || view.state === "pool_unmeasured" ? (
        <div
          className="flex items-center gap-2 text-xs"
          data-testid={
            view.state === "ok"
              ? "devops-runner-database-ok"
              : "devops-runner-database-pool-unmeasured"
          }
        >
          <StatusBadge status={view.status} palette={DATABASE_PALETTE} />
        </div>
      ) : (
        <p
          className="text-xs text-amber-200"
          title={view.detail}
          data-testid="devops-runner-database-unknown"
          data-runner-report-state="unknown"
        >
          unknown — {view.aboutPool && `${CANNOT_TELL_POOL}: `}
          {operatorUnknownReason(view.reason)}
        </p>
      )}
      {view.note && <PoolNote note={view.note} />}
      {view.endedEpisode && (
        <p
          className="text-[11px] text-muted-foreground"
          data-testid="devops-runner-database-pool-ended"
        >
          {poolEndedText(view.endedEpisode)}
        </p>
      )}
      {/* The full-pool block carries its own age, in its fixed order. An
          unknown with no report to date says why in its reason. */}
      {view.state !== "pool_saturated" &&
        (view.state !== "unknown" || view.reportedAt) && (
          <p
            className="text-[11px] text-muted-foreground"
            data-testid="devops-runner-database-age"
          >
            {reportAgeText(view.reportedAt, nowMs)}
          </p>
        )}
    </div>
  );
}
