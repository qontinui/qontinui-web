"use client";

/**
 * `overview-timeline` — the Timeline's own schedule section, read-only (plan
 * `2026-09-19-project-overview-for-business-leaders` Phase 9; plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D3).
 *
 * It renders `ScheduleSection` — the very component the Timeline page renders
 * — from the same `GET /overview/schedule` envelope (`useSchedule`), so the
 * words, the unknown figures ("Not available since … — <reason>") and the
 * provenance line are the Timeline's. Nothing in it is a control. Loading, a
 * failed read and a schedule coord could not give each say so; a failed read
 * is never "no schedule".
 */

import { ScheduleSection } from "@/app/(app)/overview/timeline/_components/ScheduleSection";
import type { DataBlockProps, OverviewTimelineArgs } from "./blockArgs";
import { BlockFrame } from "./blockChrome";
import {
  RefreshFailedNote,
  ScheduleFailed,
  ScheduleLoading,
  useScheduleRead,
} from "./scheduleBlock";

const ID = "overview.block.timeline";

function Body() {
  const read = useScheduleRead();
  if (read.state === "loading")
    return <ScheduleLoading uiBridgeId={`${ID}.loading`} />;
  if (read.state === "error") {
    return (
      <ScheduleFailed
        what="The Timeline"
        message={read.message}
        uiBridgeId={`${ID}.error`}
      />
    );
  }
  return (
    <>
      <ScheduleSection env={read.env} />
      {read.refreshError && (
        <RefreshFailedNote
          message={read.refreshError}
          uiBridgeId={`${ID}.refresh-error`}
        />
      )}
    </>
  );
}

export function OverviewTimeline(_props: DataBlockProps<OverviewTimelineArgs>) {
  return (
    <BlockFrame name="overview-timeline" uiBridgeId={ID} label="Timeline">
      <Body />
    </BlockFrame>
  );
}
