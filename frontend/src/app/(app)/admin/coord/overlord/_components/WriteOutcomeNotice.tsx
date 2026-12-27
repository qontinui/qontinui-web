"use client";

/**
 * The last label write's outcome, shown at the top of the section it was
 * written from. It stays after the re-read moves the item (a labelled finish
 * leaves the awaiting list), so the outcome and a false finish's undo offer
 * are never lost with the row.
 */

import type { WriteOutcome } from "../_lib/overlordLedger";
import { UndoOffer } from "./UndoOffer";

export function WriteOutcomeNotice({
  outcome,
  "data-testid": testId,
}: {
  outcome: WriteOutcome | undefined;
  "data-testid": string;
}) {
  if (!outcome) return null;
  return (
    <div
      role="status"
      className="space-y-1"
      data-testid={testId}
      data-write-state={outcome.state}
    >
      <p
        className={
          outcome.state === "refused"
            ? "m-0 text-xs text-destructive"
            : "m-0 text-xs text-muted-foreground"
        }
      >
        {outcome.sentence}
      </p>
      {outcome.undo && (
        <UndoOffer
          claudeCodeSessionId={outcome.undo.claudeCodeSessionId}
          data-testid={`${testId}-undo`}
        />
      )}
    </div>
  );
}
