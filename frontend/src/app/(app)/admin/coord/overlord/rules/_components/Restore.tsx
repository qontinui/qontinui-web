"use client";

import type { Entry } from "../../_rules/_lib/ruleModel";
import { wentIntoRule } from "../../_rules/_lib/suggestions";
import { ActionButton } from "../../_shared/ActionButton";
import type { RulesPage } from "../_hooks/useRulesPage";
import { returnsAsSuggestion } from "../_lib/lists";

/** Brings back what was deleted: a rule in force, or a suggestion as one. */
export function Restore({
  id,
  entry,
  page: { rules, desk },
}: {
  id: string;
  entry: Entry;
  page: RulesPage;
}) {
  return (
    <ActionButton
      id={id}
      label={wentIntoRule(entry) ? "Suggest it again" : "Restore"}
      does={
        returnsAsSuggestion(entry, rules.entries)
          ? "Brings it back as a suggestion. No run follows it until you say yes."
          : "Puts the rule back in force. The next run reads it."
      }
      effect="write"
      disabled={desk.busy}
      onPress={() => desk.restore(entry)}
    />
  );
}
