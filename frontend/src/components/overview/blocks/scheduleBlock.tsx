"use client";

/**
 * How the three schedule blocks (`overview-timeline`, `overview-plan-vs-actual`
 * and the forecast figures of `overview-kpi`) read the schedule: through the
 * Timeline's own `useSchedule`, so a figure in a document and the same figure
 * on the Timeline page are one read of one envelope and cannot disagree (plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D3).
 *
 * Loading, a failed read and a schedule that is read are three different
 * states here. A failed read is never "no schedule": the envelope itself says,
 * figure by figure, what coord could not give and why.
 */

import { Skeleton } from "@/components/ui/skeleton";
import { describeFailure } from "@/components/overview/LoadFailure";
import { useOverviewProject } from "@/app/(app)/overview/_hooks/useOverviewProject";
import { useSchedule } from "@/app/(app)/overview/_hooks/useSchedule";
import type { ScheduleEnvelope } from "@/app/(app)/overview/_lib/schedule-api";
import { BlockNotice } from "./blockChrome";

/** What a report says the schedule's figures come from. */
export const SCHEDULE_SOURCE = "the project record, as the Timeline shows it";

export type ScheduleRead =
  | { state: "loading" }
  | { state: "error"; message: string }
  | {
      state: "ready";
      env: ScheduleEnvelope;
      /** A later refresh failed; `env` is the last good read. */
      refreshError: string | null;
    };

/** The schedule for the project on screen. */
export function useScheduleRead(): ScheduleRead {
  const { projectId, hold, tenantsError } = useOverviewProject();
  const s = useSchedule(projectId, hold);
  if (tenantsError) return { state: "error", message: tenantsError };
  if (s.data) return { state: "ready", env: s.data, refreshError: s.error };
  if (s.error) return { state: "error", message: s.error };
  return { state: "loading" };
}

export function ScheduleLoading({ uiBridgeId }: { uiBridgeId: string }) {
  return (
    <div
      className="space-y-2"
      role="status"
      aria-busy
      aria-label="Loading the schedule"
      data-ui-bridge-id={uiBridgeId}
    >
      <Skeleton className="h-5 w-48" />
      <Skeleton className="h-4 w-full" />
    </div>
  );
}

export function ScheduleFailed({
  what,
  message,
  uiBridgeId,
}: {
  what: string;
  message: string;
  uiBridgeId: string;
}) {
  return (
    <BlockNotice
      tone="problem"
      live
      title={`${what} can't be read right now.`}
      detail={describeFailure(message)}
      uiBridgeId={uiBridgeId}
    />
  );
}

/** Said under a schedule that is the last good read, when the refresh failed. */
export function RefreshFailedNote({
  message,
  uiBridgeId,
}: {
  message: string;
  uiBridgeId: string;
}) {
  return (
    <p
      className="mt-2 text-xs text-muted-foreground"
      data-ui-bridge-id={uiBridgeId}
    >
      The latest update of the schedule can&rsquo;t be read right now, so this
      is the last reading. {describeFailure(message)}
    </p>
  );
}
