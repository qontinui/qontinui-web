"use client";

import type { Correction, Corrections } from "../_hooks/useCorrections";
import { ActionButton } from "../_shared/ActionButton";

/** What coord has of your answer now, and what has to be sent again. */
export function AnswerResult({
  decision,
  correction: { done, troubles },
  onAgain,
}: {
  decision: string;
  correction: Correction;
  /** Null: the form is open, and its "Send" sends what it holds now. */
  onAgain: Corrections["again"] | null;
}) {
  return (
    <div role="status" className="space-y-2 empty:hidden">
      {done && <p>{done}</p>}
      {troubles.map(({ half, message, again }) => (
        <div key={half} className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 break-words">{message}</p>
          {again && onAgain && (
            <ActionButton
              id={`overlord-activity-again-${half}-${decision}`}
              label="Try again"
              sending="Sending…"
              does={again}
              effect="write"
              onPress={() => onAgain(decision, half)}
            />
          )}
        </div>
      ))}
    </div>
  );
}
