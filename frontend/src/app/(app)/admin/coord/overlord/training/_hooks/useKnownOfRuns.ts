"use client";

import type { OverlordActivity } from "@/lib/api/operations/overlordActivity";
import { useNotReadYet } from "../../_rules/_hooks/useNotReadYet";
import type { DocumentView } from "../../_rules/_hooks/useOverlordDocument";
import { stillDisagreeing } from "../../_rules/_lib/disagreement";
import { byTitleOnly, lastVersionRead } from "../../_rules/_lib/readByRuns";
import { COMMENTS_DOCUMENT } from "../../_rules/_lib/ruleModel";
import type { Known } from "../_lib/commentMarks";

export interface KnownOfRuns extends Pick<
  Known,
  "notRead" | "titleOnly" | "overruled"
> {
  /** Why it is not known which comments no run has read; null: it is known. */
  error: string | null;
  again: () => Promise<void>;
}

/** What runs made of the comments. */
export function useKnownOfRuns(
  comments: DocumentView,
  rules: DocumentView,
  activity: OverlordActivity | null
): KnownOfRuns {
  const { entries } = comments;
  // The newest run may have read what no run has recorded: then nothing is claimed.
  const isSilent = activity?.runs[0]?.comments === null;
  const { ids, error, again } = useNotReadYet(
    COMMENTS_DOCUMENT,
    comments,
    activity && !isSilent
      ? lastVersionRead(activity.runs, "comment")
      : undefined
  );
  return {
    notRead: ids,
    titleOnly: byTitleOnly(entries),
    overruled: stillDisagreeing(
      activity?.overruled ?? [],
      entries,
      rules.state === "ready" ? rules.entries : null
    ),
    error,
    again,
  };
}
