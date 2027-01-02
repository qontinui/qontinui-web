"use client";

import { useAnswer } from "../_rules/_hooks/useAnswer";
import { readVersion } from "../_rules/_lib/documentRead";
import { RULES_DOCUMENT } from "../_rules/_lib/ruleModel";
import type { Look } from "../_lib/decisionRecord";

/** The rules that decided, as they read then. An unread title is the rule's id. */
export function useRuleTitles({
  decidedBy,
  rulesVersion,
}: Look): (rule: string) => string {
  const named =
    decidedBy !== null &&
    decidedBy.rules.length + decidedBy.overruled.length > 0;
  const { value } = useAnswer(
    named && rulesVersion !== null ? `rules ${rulesVersion}` : null,
    (pin) => readVersion(RULES_DOCUMENT, rulesVersion ?? 0, pin)
  );
  return (rule) =>
    value?.entries.find((entry) => entry.id === rule)?.title ?? rule;
}
