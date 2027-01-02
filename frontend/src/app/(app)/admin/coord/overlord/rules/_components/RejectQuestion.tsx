"use client";

import type { Entry } from "../../_rules/_lib/ruleModel";
import { ActionButton } from "../../_shared/ActionButton";
import { Panel } from "../../_shared/Panel";
import { TextField } from "../../_shared/TextField";
import type { RulesPage } from "../_hooks/useRulesPage";
import { OutcomeLine } from "./OutcomeLine";

/** Before a suggestion is rejected: why? The next suggestion can learn from it. */
export function RejectQuestion({
  suggestion,
  reason,
  page,
}: {
  suggestion: Entry;
  reason: string;
  page: RulesPage;
}) {
  const { desk } = page;
  return (
    <Panel
      heading="Reject this suggestion?"
      data-testid="overlord-rules-reject-form"
    >
      <TextField
        label="Why? (optional)"
        value={reason}
        disabled={desk.busy}
        onValue={(text) =>
          desk.work(suggestion.id, { doing: "reject", reason: text })
        }
      />
      <OutcomeLine id={suggestion.id} page={page} />
      <div className="flex flex-wrap items-center gap-2">
        <ActionButton
          id="overlord-rules-reject-confirm"
          label="Reject it"
          sending="Rejecting…"
          does="Takes the suggestion off the list. It stays under “Deleted”, and you can restore it."
          effect="write"
          disabled={desk.busy}
          onPress={() => desk.reject(suggestion, reason)}
        />
        <ActionButton
          id="overlord-rules-reject-cancel"
          label="Keep it"
          does="Closes this question. The suggestion stays."
          effect="read"
          variant="ghost"
          disabled={desk.busy}
          onPress={() => desk.work(suggestion.id, null)}
        />
      </div>
    </Panel>
  );
}
