"use client";

import { useState } from "react";
import { EarlierText } from "../../_rules/_components/EarlierText";
import { lastChangeWords } from "../../_rules/_lib/changeWords";
import { questionText } from "../../_rules/_lib/ruleLayout";
import { RULES_DOCUMENT } from "../../_rules/_lib/ruleModel";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { ActionButton } from "../../_shared/ActionButton";
import type { RulesPage } from "../_hooks/useRulesPage";
import { sourceWords } from "../_lib/ruleWords";
import { PutBack } from "./PutBack";

const UNTIL_THEN = {
  in_force: "it was in force",
  suggested: "it was only a suggestion",
  deleted: "it was deleted",
};

/** Whose rule it is, and its last change; the earlier text on request. */
export function LastChange({ rule, page }: { rule: Entry; page: RulesPage }) {
  const [asked, setAsked] = useState(false);
  if (asked) {
    return (
      <EarlierText
        document={RULES_DOCUMENT}
        entry={rule}
        now={page.now}
        names={(slug) => questionText(slug, page.rules.layout)}
        untilThen={UNTIL_THEN}
      >
        {(text, { changedAt: until, onlyOnPage }) => (
          <PutBack
            id="overlord-rules-put-back"
            rule={rule}
            earlier={{ text, until, onlyOnPage }}
            page={page}
          />
        )}
      </EarlierText>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <p className="max-w-prose min-w-0 break-words">
        {sourceWords(rule, page.now)} {lastChangeWords(rule, page.now)}
      </p>
      {rule.changed && (
        <ActionButton
          id="overlord-rules-history"
          label="Show the earlier text"
          does="Looks for the last change of this rule and shows both texts."
          effect="read"
          variant="ghost"
          className="-ml-2 h-7 px-2 text-xs"
          onPress={() => setAsked(true)}
        />
      )}
    </div>
  );
}
