"use client";

import type { OverlordActivity } from "@/lib/api/operations/overlordActivity";
import type { ActivityPage } from "../_hooks/useActivityPage";
import { followUpResults, followUpsSentence } from "../_lib/listWords";
import { ClosedGroup } from "./ClosedGroup";

/** Work that did not start by itself. Its lines are read when somebody wants them. */
export function FollowUps({
  activity,
  page,
}: {
  activity: OverlordActivity;
  page: ActivityPage;
}) {
  const { groups, filter, followUps } = page;
  const group = groups.find(({ list }) => list === "follow_ups");
  const sentence = followUpsSentence(
    activity,
    followUps,
    group?.count ?? 0,
    filter
  );
  if (sentence === null) return null;
  return (
    <ClosedGroup
      list="follow_ups"
      label={sentence}
      lines={group?.lines ?? []}
      page={page}
    >
      <p>{followUpResults(activity)}</p>
      {followUps !== "listed" && (
        <p role="status" className="text-muted-foreground">
          {followUps === "failed"
            ? "The follow-ups could not be read."
            : "Reading the follow-ups…"}
        </p>
      )}
    </ClosedGroup>
  );
}
