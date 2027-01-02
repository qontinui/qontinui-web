"use client";

import { ActionButton } from "../../_shared/ActionButton";
import type { TrainingPage } from "../_hooks/useTrainingPage";
import { nameOf } from "../_hooks/useWriting";

/** What the page has to tell that nothing in the open comment says. */
export function Notices({
  page: { missing, writes, writing, opened, goOn },
}: {
  page: TrainingPage;
}) {
  const { outcome } = writes;
  return (
    <div role="status" className="space-y-1 text-sm empty:hidden">
      {missing && (
        <p>This project has no comment with the id in the address.</p>
      )}
      {outcome && outcome.id !== opened && (
        <p className="break-words">
          “{outcome.title}”: {outcome.result.message}
        </p>
      )}
      {[...writing.unsaved]
        .filter(([id]) => id !== opened)
        .map(([id, work]) => (
          <div key={id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="min-w-0 break-words">
              What you wrote for {nameOf(work)} is not saved yet.
            </p>
            <ActionButton
              id={`overlord-training-go-on-${id}`}
              label="Go on with what you wrote"
              does="Opens the comment with your text in it."
              effect="read"
              onPress={() => goOn(id)}
            />
          </div>
        ))}
    </div>
  );
}
