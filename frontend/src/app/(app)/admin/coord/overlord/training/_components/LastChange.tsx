"use client";

import { useState } from "react";
import { EarlierText } from "../../_rules/_components/EarlierText";
import { lastChangeWords } from "../../_rules/_lib/changeWords";
import { COMMENTS_DOCUMENT, type Entry } from "../../_rules/_lib/ruleModel";
import { ActionButton } from "../../_shared/ActionButton";
import type { TrainingPage } from "../_hooks/useTrainingPage";
import { ruleName } from "../_lib/commentFacts";

/** When the comment last changed, by whom and why; the text before on request. */
export function LastChange({
  comment,
  page,
}: {
  comment: Entry;
  page: TrainingPage;
}) {
  const [asked, setAsked] = useState(false);
  if (asked) {
    return (
      <EarlierText
        document={COMMENTS_DOCUMENT}
        entry={comment}
        now={page.now}
        names={(id) => ruleName(id, page.rules.entries)}
      />
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <p className="min-w-0 break-words">
        {lastChangeWords(comment, page.now)}
      </p>
      {comment.changed && (
        <ActionButton
          id="overlord-training-history"
          label="Show the earlier text"
          does="Looks for the last change of this comment and shows both texts."
          effect="read"
          variant="ghost"
          className="-ml-2 h-7 px-2 text-xs"
          onPress={() => setAsked(true)}
        />
      )}
    </div>
  );
}
