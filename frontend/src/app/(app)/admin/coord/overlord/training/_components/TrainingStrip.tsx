"use client";

import { HealthStrip } from "@/components/console";
import { NotRead } from "../../_components/NotRead";
import { clock } from "../../_lib/words";
import type { TrainingPage } from "../_hooks/useTrainingPage";
import { trainingState } from "../_lib/trainingState";

/** Does a comment wait for you, do runs read them, and what could not be read. */
export function TrainingStrip({
  page: { now, comments, rules, use, runs },
}: {
  page: TrainingPage;
}) {
  const { level, headline, detail } = trainingState(
    comments.entries.filter(({ state }) => state === "suggested").length,
    comments.error === null ? null : comments.readAt,
    use.activity,
    use.failed,
    now
  );
  return (
    <div className="space-y-2">
      <HealthStrip
        level={level}
        headline={headline}
        detail={
          <>
            {detail.join(" ")}{" "}
            {/* Every few minutes: nobody wants to hear it. */}
            <span aria-live="off">As of {clock(comments.readAt, now)}.</span>
          </>
        }
        data-testid="overlord-training-state"
      />
      {use.error !== null && (
        <NotRead
          id="overlord-training-activity-again"
          why={use.error}
          onAgain={use.refresh}
        />
      )}
      {runs.error !== null && (
        <NotRead
          id="overlord-training-runs-again"
          what="Which comments no run has read yet is not known."
          why={runs.error}
          onAgain={runs.again}
        />
      )}
      {rules.error !== null && (
        <NotRead
          id="overlord-training-rules-again"
          what="The rules could not be read."
          why={rules.error}
          onAgain={rules.refresh}
        />
      )}
    </div>
  );
}
