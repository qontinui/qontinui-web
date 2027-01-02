"use client";

import { ActionButton } from "../../_shared/ActionButton";
import type { RulesPage } from "../_hooks/useRulesPage";
import { isUnsaved, leftOver } from "../_lib/work";
import type { Work } from "../_lib/work";

/** What you wrote for an entry that somebody moved or removed meanwhile. */
export function KeptText({
  id,
  work,
  page: { desk },
}: {
  id: string;
  work: Work;
  page: RulesPage;
}) {
  if (!isUnsaved(work)) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <p className="max-w-prose break-words whitespace-pre-line">
        What you wrote before is kept here: “{leftOver(work)}”
      </p>
      <ActionButton
        id="overlord-rules-drop"
        label="Drop it"
        does="Throws away what you wrote."
        effect="read"
        disabled={desk.busy}
        onPress={() => desk.work(id, null)}
      />
    </div>
  );
}
