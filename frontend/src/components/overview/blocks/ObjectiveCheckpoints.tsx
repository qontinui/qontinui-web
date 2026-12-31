"use client";

/**
 * `objective-checkpoints metric=<name>` — a success measure's checkpoint
 * results, from the objectives read (plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D3, D9;
 * the read is plan `2026-11-07-overview-objectives-view-web-half-lands-by-successor`).
 *
 * That read is not served by every backend yet, and the block keeps the two
 * kinds of failure apart:
 *
 * - **404** — a backend that predates the objectives read: "not available
 *   yet". Only a 404 says this.
 * - **anything else** — a 5xx, a refusal, a dropped connection, an answer in
 *   a form this page cannot read: "can't be read right now". Never "not
 *   available yet", which would claim the feature is missing when the read
 *   merely failed.
 *
 * When it serves, the block shows each checkpoint of the named measure: its
 * name, its due date and the tally of its criteria, in the objectives read's
 * own types (`objectives-api.ts`). A body that is not a list of measures is
 * refused as unreadable; a measure the read does not return is "no measure
 * named …" only when the read says its document list is complete.
 */

import { useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { useSharedRead } from "@/components/overview/editing/sharedReads";
import { describeFailure } from "@/components/overview/LoadFailure";
import { Provenance } from "@/components/presentation/Provenance";
import { useOverviewPin } from "@/components/overview/view-context";
import { useOverviewProject } from "@/app/(app)/overview/_hooks/useOverviewProject";
import {
  fetchObjectives,
  isNotServed,
  type CheckpointResultRead,
  type MetricRead,
  type ObjectivesRead,
} from "@/app/(app)/overview/_lib/objectives-api";
import { formatDay } from "@/app/(app)/overview/_lib/timeline";
import type { DataBlockProps, ObjectiveCheckpointsArgs } from "./blockArgs";
import { BlockFrame, BlockNotice } from "./blockChrome";
import { Served } from "./served";

const SOURCE = "the project's success measures";

type ObjectivesState =
  | { state: "loading" }
  | { state: "not-served" }
  | { state: "failed"; message: string }
  | { state: "ready"; body: ObjectivesRead };

type Lookup =
  | {
      kind: "found";
      title: string;
      checkpoints: CheckpointResultRead[];
      asOf: string | null;
    }
  | { kind: "absent" }
  | { kind: "uncertain" }
  | { kind: "unreadable" };

/**
 * The objectives read, shared by every block of the document, for the project
 * on screen. What was read is held with the project it was read for, so after
 * a project switch the previous project's answer is never shown, not even for
 * a frame: it reads as loading until the new project's own read lands.
 */
function useObjectives(
  projectId: string | null,
  hold: boolean
): ObjectivesState {
  const share = useSharedRead();
  const pin = useOverviewPin();
  const project = pin?.tenant ?? projectId;
  const [held, setHeld] = useState<{
    project: string | null;
    state: ObjectivesState;
  }>({ project, state: { state: "loading" } });
  useEffect(() => {
    if (hold) return;
    let live = true;
    share(
      ["objectives", project, pin?.tenant],
      () => fetchObjectives({ pin }),
      "objectives"
    ).then(
      (body) => live && setHeld({ project, state: { state: "ready", body } }),
      (err: unknown) => {
        if (!live) return;
        setHeld({
          project,
          state: isNotServed(err)
            ? { state: "not-served" }
            : {
                state: "failed",
                message: err instanceof Error ? err.message : String(err),
              },
        });
      }
    );
    return () => {
      live = false;
    };
  }, [project, pin, hold, share]);
  return held.project === project ? held.state : { state: "loading" };
}

/** The named measure in the objectives read. A body that is not a list of
 *  measures (a proxy page, a half-written answer) is unreadable, not empty. */
export function lookUpMeasure(body: ObjectivesRead, name: string): Lookup {
  if (!body || !Array.isArray(body.metrics)) return { kind: "unreadable" };
  const metric: MetricRead | undefined = body.metrics.find(
    (m) => m?.name === name
  );
  if (!metric) {
    // A list the read could not vouch for may be missing this measure.
    return body.document_list_complete === true
      ? { kind: "absent" }
      : { kind: "uncertain" };
  }
  if (!Array.isArray(metric.checkpoint_results)) return { kind: "unreadable" };
  return {
    kind: "found",
    title: metric.title || name,
    checkpoints: metric.checkpoint_results,
    asOf: body.generated_at ?? null,
  };
}

function tallyWords({
  met,
  missed,
  unknown,
}: CheckpointResultRead["tally"]): string {
  return `${met} met, ${missed} missed, ${unknown} not measured`;
}

function Body({ metric, uiBridgeId }: { metric: string; uiBridgeId: string }) {
  const { projectId, hold, tenantsError } = useOverviewProject();
  const read = useObjectives(projectId, hold);
  const cantRead = (detail: string) => (
    <BlockNotice
      tone="problem"
      live
      title="Checkpoint results can't be read right now."
      detail={detail}
      uiBridgeId={`${uiBridgeId}.error`}
    />
  );
  if (tenantsError) return cantRead(describeFailure(tenantsError));
  if (read.state === "loading") {
    return (
      <div
        className="space-y-2"
        role="status"
        aria-busy
        aria-label="Loading the checkpoint results"
        data-ui-bridge-id={`${uiBridgeId}.loading`}
      >
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-4 w-full" />
      </div>
    );
  }
  if (read.state === "not-served") {
    return (
      <BlockNotice
        title="Checkpoint results are not available yet"
        detail="This project's overview doesn't serve its success measures' checkpoints yet. When it does, this block will show them."
        uiBridgeId={`${uiBridgeId}.not-available`}
      />
    );
  }
  if (read.state === "failed") return cantRead(describeFailure(read.message));
  const found = lookUpMeasure(read.body, metric);
  if (found.kind === "unreadable") {
    return cantRead("The answer came back in a form this page can't read.");
  }
  if (found.kind !== "found") {
    return (
      <BlockNotice
        tone="problem"
        title={
          <>
            No measure named <code>{metric}</code>{" "}
            {found.kind === "absent" ? "in this project" : "was returned"}
          </>
        }
        detail={
          found.kind === "absent"
            ? "Check the measure's name in this block's settings."
            : "The list of measures may be incomplete right now, so it may still exist."
        }
        uiBridgeId={`${uiBridgeId}.missing`}
      />
    );
  }
  return (
    <>
      <h3 className="font-medium text-foreground">
        <Served text={found.title} />: checkpoints
      </h3>
      {found.checkpoints.length === 0 ? (
        <p className="mt-1 text-muted-foreground">
          This measure declares no checkpoints.
        </p>
      ) : (
        <ul className="mt-2 space-y-2">
          {found.checkpoints.map((c, i) => (
            <li
              key={c.id}
              className="border-t border-border/60 pt-2"
              data-ui-bridge-id={`${uiBridgeId}.checkpoint.${c.id}`}
            >
              <p className="text-foreground">
                {c.label ? <Served text={c.label} /> : `Checkpoint ${i + 1}`}
                <span className="ml-2 text-xs text-muted-foreground">
                  {c.due
                    ? `due ${formatDay(c.due) ?? c.due}`
                    : "no due date given"}
                </span>
              </p>
              <p className="text-xs text-muted-foreground">
                {tallyWords(c.tally)}
              </p>
              {c.status_reason && (
                <p className="text-xs text-muted-foreground">
                  <Served text={c.status_reason} />
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2">
        <Provenance persistent source={SOURCE} asOf={found.asOf} />
      </div>
    </>
  );
}

export function ObjectiveCheckpoints({
  args,
}: DataBlockProps<ObjectiveCheckpointsArgs>) {
  const uiBridgeId = `overview.block.objective-checkpoints.${args.metric}`;
  return (
    <BlockFrame
      name="objective-checkpoints"
      uiBridgeId={uiBridgeId}
      label="Success measure checkpoints"
    >
      <Body metric={args.metric} uiBridgeId={uiBridgeId} />
    </BlockFrame>
  );
}
