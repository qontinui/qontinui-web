"use client";

import { useRef } from "react";
import { useChangesSince } from "../../_rules/_hooks/useChangesSince";
import type { ChangesSince } from "../../_rules/_hooks/useChangesSince";
import type { DocumentView } from "../../_rules/_hooks/useOverlordDocument";
import { RULES_DOCUMENT } from "../../_rules/_lib/ruleModel";

/**
 * The rules that read differently than at `since`. A suggestion is no rule yet. It
 * is asked again after every change; until then the answer before stays.
 */
export function useRuleChanges(
  rules: Pick<DocumentView, "entries" | "version">,
  since: string | null
): ChangesSince {
  const answer = useChangesSince(RULES_DOCUMENT, rules, since);
  const last = useRef(answer);
  if (answer.state !== "loading") last.current = answer;
  const shown = last.current.state === "ready" ? last.current : answer;
  return {
    ...shown,
    changes: shown.changes.filter(({ before, now }) =>
      [before, now].some((entry) => entry?.state === "in_force")
    ),
  };
}
