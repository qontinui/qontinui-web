"use client";

import { ActionButton } from "../../_shared/ActionButton";
import type { TrainingPage } from "../_hooks/useTrainingPage";
import { ALL_COMMENTS, isFiltered, listSentence } from "../_lib/commentList";

/** What the list holds, and the way back from a filter. */
export function ListLine({
  page: { comments, lists, filter, setFilter },
}: {
  page: TrainingPage;
}) {
  if (comments.entries.length === 0) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground"
    >
      <p>{listSentence(comments.entries, lists, filter)}</p>
      {isFiltered(filter) && (
        <ActionButton
          id="overlord-training-all"
          label="Show all"
          does="Takes the filter and the search away."
          effect="read"
          className="h-7 px-2 text-xs"
          onPress={() => setFilter(ALL_COMMENTS)}
        />
      )}
    </div>
  );
}
