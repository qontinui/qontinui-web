"use client";

import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import { earlierText } from "../../_rules/_lib/changeWords";
import { differing } from "../../_rules/_lib/conflict";
import { draftOf } from "../../_rules/_lib/ruleModel";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { ActionButton } from "../../_shared/ActionButton";
import type { EarlierText } from "../_hooks/useRuleDesk";
import type { RulesPage } from "../_hooks/useRulesPage";
import { asksIfLooser, formWithText } from "../_lib/ruleForm";

/** Writes an earlier text into a rule again, where that would change anything. */
export function PutBack({
  id,
  rule,
  earlier,
  page: { now, desk },
}: {
  id: string;
  rule: Entry;
  earlier: EarlierText;
  page: RulesPage;
}) {
  const { text, until, onlyOnPage } = earlier;
  const possible =
    rule.state === "in_force" && rule.editable && rule.reach !== "program";
  if (!possible || differing(draftOf(rule), draftOf(text)).length === 0) {
    return null;
  }
  const asks = asksIfLooser(formWithText(rule, text, "", onlyOnPage));
  return (
    <CoordAdminOnly>
      <ActionButton
        id={id}
        label={`Put back ${earlierText(until, now)}`}
        does={
          asks
            ? "Opens the form with the earlier text in it."
            : "Writes the earlier text into the rule. The next run reads it."
        }
        effect={asks ? "read" : "write"}
        disabled={desk.busy}
        onPress={() => desk.putBack(rule, earlier)}
      />
    </CoordAdminOnly>
  );
}
