"use client";

/**
 * `overview-kpi <figure>` — one headline figure with its source and as-of
 * (plan `2026-09-19-project-overview-for-business-leaders` Phase 9; plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D3).
 *
 * The figures are a closed list over reads the overview already makes, read
 * the way the pages that own them read them:
 *
 * - `forecast-finish`, `slip`, `current-phase`, `next-gate` — the Timeline's
 *   own schedule (`GET /overview/schedule`, through `useSchedule`), worded as
 *   the Timeline's header words them (a slip is "3 weeks late", never a signed
 *   number), so the figure here is the figure on the Timeline;
 * - `work-done`, `work-in-progress`, `work-planned` — coord's project-state
 *   count, through the Summary's own loader and buckets, labelled with the
 *   Summary's words.
 *
 * A figure that cannot be produced reads "not measured — <reason>", never a
 * `0` or a blank.
 */

import { useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { describeFailure } from "@/components/overview/LoadFailure";
import { useSharedRead } from "@/components/overview/editing/sharedReads";
import { Provenance } from "@/components/presentation/Provenance";
import { useOverviewPin } from "@/components/overview/view-context";
import { useOverviewProject } from "@/app/(app)/overview/_hooks/useOverviewProject";
import { loadWorkCounts } from "@/app/(app)/overview/_hooks/useSummaryData";
import {
  PROGRESS_BUCKETS,
  type ProgressBucket,
  type ProgressReading,
} from "@/app/(app)/overview/_lib/progress";
import { unknownWhy, whereNow } from "@/app/(app)/overview/_lib/schedule";
import type { ScheduleEnvelope } from "@/app/(app)/overview/_lib/schedule-api";
import { describeSlip, formatDay } from "@/app/(app)/overview/_lib/timeline";
import type { DataBlockProps, KpiFigure, OverviewKpiArgs } from "./blockArgs";
import { BlockFrame, BlockNotice } from "./blockChrome";
import {
  RefreshFailedNote,
  SCHEDULE_SOURCE,
  useScheduleRead,
} from "./scheduleBlock";
import { NotMeasured } from "./served";

/** One figure, ready to show: a value, or the reason there is none. */
interface Reading {
  value: string | null;
  reason: string;
  detail: string | null;
}

type Loaded<T> =
  | { state: "loading" }
  | { state: "error"; message: string }
  | ({ state: "ready" } & T);

const WORK_SOURCE = "coord's count of the project's work";

const WORK_BUCKET: Record<string, ProgressBucket> = {
  "work-done": "done",
  "work-in-progress": "in_progress",
  "work-planned": "planned",
};

const FORECAST_LABEL: Record<string, string> = {
  "forecast-finish": "Expected to finish",
  slip: "Against plan",
  "current-phase": "Where it is now",
  "next-gate": "Next gate",
};

function kpiLabel(figure: KpiFigure): string {
  const bucket = WORK_BUCKET[figure];
  if (bucket) {
    return PROGRESS_BUCKETS.find((b) => b.key === bucket)?.label ?? figure;
  }
  return FORECAST_LABEL[figure] ?? figure;
}

function forecastReading(figure: KpiFigure, env: ScheduleEnvelope): Reading {
  const f = env.forecast;
  switch (figure) {
    case "forecast-finish": {
      const finish = f.value ? formatDay(f.value.forecast_finish) : null;
      return {
        value: finish,
        reason: f.value ? "the forecast gives no finish date" : unknownWhy(f),
        detail: finish
          ? f.value?.position === "finished"
            ? "When the last phase ended."
            : "From the phases as recorded so far, against the plan."
          : null,
      };
    }
    case "slip":
      return {
        value: f.value ? (describeSlip(f.value.slip_days)?.text ?? null) : null,
        reason: f.value ? "the forecast gives no slip yet" : unknownWhy(f),
        detail: null,
      };
    case "current-phase": {
      const phases = env.phases.value;
      if (phases === null) {
        return { value: null, reason: unknownWhy(env.phases), detail: null };
      }
      const now = whereNow(phases);
      return { value: now.headline, reason: "", detail: now.detail || null };
    }
    default: {
      const gates = env.gates.items.value;
      if (gates === null) {
        return {
          value: null,
          reason: unknownWhy(env.gates.items),
          detail: null,
        };
      }
      const next = gates.find((g) => g.verdict === "pending");
      if (!next && env.gates.read.truncated) {
        return {
          value: null,
          reason: "some of the project's gates were not read",
          detail: null,
        };
      }
      if (gates.length === 0) {
        return {
          value: null,
          reason: "no decision gates are recorded for this project",
          detail: null,
        };
      }
      return {
        value: next ? next.title : "All gates decided",
        reason: "",
        detail: null,
      };
    }
  }
}

function workReading(figure: KpiFigure, reading: ProgressReading): Reading {
  if (!reading.counted) {
    return { value: null, reason: reading.reason, detail: null };
  }
  const bucket = WORK_BUCKET[figure]!;
  return {
    value: String(reading.progress.counts[bucket]),
    reason: "",
    detail: `of ${reading.progress.total} pieces of work counted`,
  };
}

/** The Summary's work counts; every `work-*` figure on a document shares one
 *  read of them (`sharedReads.tsx`). */
function useWorkCounts(projectId: string | null, hold: boolean) {
  type Counts = Loaded<{ reading: ProgressReading; asOf: string | null }>;
  // Held with the project it was read for: after a project switch the
  // previous project's counts are never shown, not even for a frame.
  const pin = useOverviewPin();
  const project = pin?.tenant ?? projectId;
  const [held, setHeld] = useState<{ project: string | null; state: Counts }>({
    project,
    state: { state: "loading" },
  });
  const share = useSharedRead();
  useEffect(() => {
    if (hold) return;
    let live = true;
    share(
      ["work-counts", project, pin?.tenant],
      () => loadWorkCounts({ pin }),
      "work-counts"
    ).then(
      (loaded) =>
        live && setHeld({ project, state: { state: "ready", ...loaded } }),
      (err: unknown) =>
        live &&
        setHeld({
          project,
          state: {
            state: "error",
            message: err instanceof Error ? err.message : String(err),
          },
        })
    );
    return () => {
      live = false;
    };
  }, [project, pin, hold, share]);
  const loading: Counts = { state: "loading" };
  return held.project === project ? held.state : loading;
}

function Figure({
  figure,
  state,
  source,
  refreshError = null,
  uiBridgeId,
}: {
  figure: KpiFigure;
  state: Loaded<{ reading: Reading; asOf: string | null }>;
  source: string;
  /** A later refresh failed; the figure is the last good read. */
  refreshError?: string | null;
  uiBridgeId: string;
}) {
  const label = kpiLabel(figure);
  return (
    <BlockFrame name="overview-kpi" uiBridgeId={uiBridgeId} label={label}>
      <p className="text-sm text-muted-foreground">{label}</p>
      {state.state === "loading" && (
        <Skeleton
          className="mt-2 h-8 w-32"
          role="status"
          aria-busy
          aria-label="Loading this figure"
        />
      )}
      {state.state === "error" && (
        <BlockNotice
          tone="problem"
          live
          title="This figure can't be read right now."
          detail={describeFailure(state.message)}
          uiBridgeId={`${uiBridgeId}.error`}
        />
      )}
      {state.state === "ready" && (
        <>
          <p
            className="mt-1 font-[family-name:var(--font-overview-serif)] text-2xl text-foreground"
            data-ui-bridge-id={`${uiBridgeId}.value`}
          >
            {state.reading.value ?? (
              <NotMeasured
                reason={state.reading.reason}
                className="text-base"
              />
            )}
          </p>
          {state.reading.detail && (
            <p className="mt-1 text-xs text-muted-foreground">
              {state.reading.detail}
            </p>
          )}
          <div className="mt-2">
            <Provenance persistent source={source} asOf={state.asOf} />
          </div>
          {refreshError !== null && (
            <RefreshFailedNote
              message={refreshError}
              uiBridgeId={`${uiBridgeId}.refresh-failed`}
            />
          )}
        </>
      )}
    </BlockFrame>
  );
}

function WorkFigure({ figure }: { figure: KpiFigure }) {
  const { projectId, hold, tenantsError } = useOverviewProject();
  const counts = useWorkCounts(projectId, hold);
  const state: Loaded<{ reading: Reading; asOf: string | null }> = tenantsError
    ? { state: "error", message: tenantsError }
    : counts.state === "ready"
      ? {
          state: "ready",
          reading: workReading(figure, counts.reading),
          asOf: counts.asOf,
        }
      : counts;
  return (
    <Figure
      figure={figure}
      state={state}
      source={WORK_SOURCE}
      uiBridgeId={`overview.block.kpi.${figure}`}
    />
  );
}

function ForecastFigure({ figure }: { figure: KpiFigure }) {
  const read = useScheduleRead();
  const state: Loaded<{ reading: Reading; asOf: string | null }> =
    read.state === "ready"
      ? {
          state: "ready",
          reading: forecastReading(figure, read.env),
          asOf: read.env.observed_at,
        }
      : read;
  return (
    <Figure
      figure={figure}
      state={state}
      source={SCHEDULE_SOURCE}
      refreshError={read.state === "ready" ? read.refreshError : null}
      uiBridgeId={`overview.block.kpi.${figure}`}
    />
  );
}

export function OverviewKpi({ args }: DataBlockProps<OverviewKpiArgs>) {
  return args.figure in WORK_BUCKET ? (
    <WorkFigure figure={args.figure} />
  ) : (
    <ForecastFigure figure={args.figure} />
  );
}
