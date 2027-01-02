"use client";

import type { OverlordActivity } from "@/lib/api/operations/overlordActivity";
import type { ActivityPage } from "../_hooks/useActivityPage";
import { nothingShown } from "../_lib/listWords";
import { WINDOW_WORDS } from "../_lib/stateLine";
import { ActionButton } from "../_shared/ActionButton";

/** Why no session is listed, and how to see more. */
export function NothingShown({
  activity,
  page,
}: {
  activity: OverlordActivity;
  page: ActivityPage;
}) {
  const { groups, filter, followUps, now, change } = page;
  const words = nothingShown(activity, groups, filter, followUps, now);
  if (words === null) return null;
  const { hours, longest } = activity;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      <p role="status">{words}</p>
      {hours < longest && (
        <ActionButton
          id="overlord-activity-longest"
          label={`Look at the last ${WINDOW_WORDS[longest]}`}
          does="Reads the longest time that this page can show."
          effect="read"
          onPress={() => change({ hours: longest })}
        />
      )}
      {(filter.query !== "" || filter.since !== null) && (
        <ActionButton
          id="overlord-activity-show-all"
          label="Show all"
          does="Clears the search and shows what is older than your last visit, too."
          effect="read"
          variant="ghost"
          onPress={() => change({ query: "", sinceVisit: false })}
        />
      )}
    </div>
  );
}
